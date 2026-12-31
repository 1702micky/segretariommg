"use strict";

  // ============================================================
  // CATALOGO LABORATORIO LOCALE + SPECIMEN
  // ============================================================

  let labCatalog = [];
  let labCatalogPromise = null;

  async function ensureLabCatalog() {
    if (labCatalog.length) return labCatalog;

    if (!labCatalogPromise) {
      labCatalogPromise = fetch(
        extensionUrl("lab_catalog.json", "catalogo locale")
      )
        .then(response => {
          if (!response.ok) {
            throw new Error(`Catalogo laboratorio HTTP ${response.status}`);
          }
          return response.json();
        })
        .then(data => {
          labCatalog = Array.isArray(data?.entries) ? data.entries : [];
          return labCatalog;
        })
        .catch(error => {
          labCatalogPromise = null;
          console.warn("Segretario MMG: catalogo laboratorio non disponibile.", error);
          return [];
        });
    }

    return labCatalogPromise;
  }






  function matchCatalog(query) {
    if (!labCatalog.length) return null;

    let best = null;
    let bestScore = 0;
    let secondScore = 0;

    for (const entry of labCatalog) {
      const aliases = [
        entry?.name,
        ...(Array.isArray(entry?.aliases) ? entry.aliases : [])
      ].filter(Boolean);

      let score = 0;

      for (const alias of aliases) {
        if (!specimenCompatible(query, alias)) continue;
        score = Math.max(score, catalogScore(query, alias));
      }

      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        best = entry;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }

    if (!best || bestScore < 650) return null;

    // Evita associazioni deboli/ambigue.
    if (bestScore < 900 && bestScore - secondScore < 80) {
      return null;
    }

    return {
      entry: best,
      score: bestScore
    };
  }

  function gridMatchesCatalogEntry(entry, query, exams = getAvailableExams()) {
    const aliases = [
      entry?.name,
      ...(Array.isArray(entry?.aliases) ? entry.aliases : [])
    ].filter(Boolean);

    const scored = exams
      .filter(exam => specimenCompatible(query, exam))
      .map(exam => {
        let score = 0;
        for (const alias of aliases) {
          score = Math.max(score, catalogScore(alias, exam));
        }
        return { exam, score };
      })
      .filter(x => x.score >= 650)
      .sort((a, b) => b.score - a.score);

    if (!scored.length) return [];

    const top = scored[0].score;
    return scored
      .filter(x => x.score === top)
      .map(x => x.exam);
  }


  function resolveExamName(query) {
    const q = normalizeExamName(query);
    const nonHdl = /\bNON HDL\b/.test(q);
    const specialConcept = getExamConcept(query);
    const reflexTsh = SegretarioLab.isTshReflexLabel(query);
    const exams = getAvailableExams().filter(exam => {
      const name = normalizeExamName(exam);
      return /\bNON HDL\b/.test(name) === nonHdl &&
        (!reflexTsh || SegretarioLab.isTshReflexLabel(exam));
    });

    if (!q) {
      return {
        success: false,
        reason: "not_found",
        query
      };
    }

    // Preferenze catalogo forti per denominazioni di laboratorio ricorrenti.
    // Servono soprattutto quando in Grid esistono prestazioni amministrative
    // più specifiche del nome usato dal laboratorio.
    if (specialConcept === "EGFR") {
      const targets = exams.filter(exam => getExamConcept(exam) === "EGFR");
      if (targets.length === 1) return {success:true, exam:targets[0], method:"concept", concept:"EGFR"};
      return {success:false, reason:targets.length ? "ambiguous" : "not_found", query, candidates:targets};
    }

    if (specialConcept === "AMYLASE" && !/ISOENZIM|PANCREATIC|DRENAGGIO/.test(q)) {
      const entry = findCatalogEntryByCode("90.06.4_2");
      if (entry) {
        const matches = exams.filter(exam =>
          specimenCompatible(query, exam) && getExamConcept(exam) === "AMYLASE"
        );
        if (matches.length === 1) return {success:true,exam:matches[0],method:"eumed-special-amylase",concept:"AMYLASE"};
        if (!matches.length) return {success:false,reason:"known_not_in_grid",query,catalogEntry:entry};
      }
    }

    // v0.10.2: concept-first. Se in Eumed esiste una sola prestazione
    // con lo stesso concetto clinico, usala come target naturale.
    if (specialConcept) {
      const conceptMatches = exams.filter(exam =>
        specimenCompatible(query, exam) &&
        getExamConcept(exam) === specialConcept
      );

      if (conceptMatches.length === 1) {
        return {
          success: true,
          exam: conceptMatches[0],
          method: "eumed-concept-first",
          concept: specialConcept
        };
      }
    }

    if (specialConcept === "NON_HDL" && !exams.length) return { success: false, reason: "not_found", query };

    if (specialConcept === "ACR") {
      const acr = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (n.includes("MICROALBUMINURIA") && n.includes("ACR")) ||
               (n.includes("ALBUMINA") && n.includes("CREATININA") && (n.includes("ACR") || n.includes("RAPPORTO")));
      });
      if (acr.length === 1) {
        return { success: true, exam: acr[0], method: "catalog-special-acr", concept: "ACR" };
      }
    }

    if (specialConcept === "VES") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (
          /\bVES\b/.test(n) ||
          (
            n.includes("VELOCITA") &&
            n.includes("SEDIMENTAZIONE")
          )
        );
      });

      if (matches.length === 1) {
        return {
          success: true,
          exam: matches[0],
          method: "eumed-special-ves",
          concept: "VES"
        };
      }
    }

    if (specialConcept === "IRON") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (
          /\bFERRO\b/.test(n) ||
          n.includes("SIDEREMIA")
        ) && !n.includes("FERRITINA");
      });

      if (matches.length === 1) {
        return {
          success: true,
          exam: matches[0],
          method: "eumed-special-iron",
          concept: "IRON"
        };
      }
    }

    if (specialConcept === "FT4") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (
          /\bFT4\b/.test(n) ||
          (
            n.includes("TIROXINA") &&
            n.includes("LIBERA")
          )
        );
      });

      if (matches.length === 1) {
        return {
          success: true,
          exam: matches[0],
          method: "eumed-special-ft4",
          concept: "FT4"
        };
      }
    }

    if (specialConcept === "FT3") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (
          /\bFT3\b/.test(n) ||
          (
            n.includes("TRIIODOTIRONINA") &&
            n.includes("LIBERA")
          )
        );
      });

      if (matches.length === 1) {
        return {
          success: true,
          exam: matches[0],
          method: "eumed-special-ft3",
          concept: "FT3"
        };
      }
    }

    if (specialConcept === "AST") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (
          /\bAST\b/.test(n) ||
          /\bGOT\b/.test(n) ||
          n.includes("ASPARTATO AMINOTRANSFERASI")
        );
      });

      if (matches.length === 1) {
        return {
          success: true,
          exam: matches[0],
          method: "eumed-special-ast",
          concept: "AST"
        };
      }
    }

    if (specialConcept === "GLUCOSE") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return specimenCompatible(query, exam) && n.includes("GLUCOSIO") &&
               !n.includes("URIN") &&
               !n.includes("CURVA") &&
               !n.includes("CARICO");
      });
      if (matches.length === 1) {
        return { success: true, exam: matches[0], method: "eumed-special-glucose", concept: "GLUCOSE" };
      }
    }

    if (specialConcept === "GGT") {
      const preferred = exams.filter(exam => {
        return getExamConcept(exam) === "GGT" && specimenCompatible(query, exam);
      });

      if (preferred.length === 1) {
        return {
          success: true,
          exam: preferred[0],
          method: "eumed-special-ggt",
          concept: "GGT"
        };
      }
    }

    if (specialConcept === "VITAMIN_D") {
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return n.includes("VITAMINA D") && (n.includes("25") || n.includes("OH"));
      });
      if (matches.length === 1) {
        return { success: true, exam: matches[0], method: "eumed-special-vitamin-d", concept: "VITAMIN_D" };
      }
    }

    if (specialConcept === "CREATININE") {
      const preferred = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return n.includes("CREATININA") &&
               !n.includes("URIN") &&
               !n.includes("ACR") &&
               (n.includes("EGFR") || n.includes("EVENTUALE"));
      });
      if (preferred.length === 1) {
        return { success: true, exam: preferred[0], method: "eumed-special-creatinine-egfr", concept: "CREATININE" };
      }
      const matches = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return n.includes("CREATININA") && !n.includes("URIN") && !n.includes("ACR");
      });
      if (matches.length === 1) {
        return { success: true, exam: matches[0], method: "eumed-special-creatinine", concept: "CREATININE" };
      }
    }

    if (specialConcept === "PHOSPHATE") {
      const phosphate = exams.filter(exam =>
        normalizeExamName(exam).includes("FOSFATO INORGANICO") && specimenCompatible(query,exam)
      );

      if (phosphate.length === 1) {
        return {
          success: true,
          exam: phosphate[0],
          method: "catalog-special-phosphate",
          concept: "PHOSPHATE"
        };
      }
    }

    if (
      specialConcept === "BILIRUBIN_TOTAL" &&
      (q.includes("BILIRUBINA TOTALE") || q.includes("BILIRUBINA REFLEX"))
    ) {
      const reflex = exams.filter(exam =>
        normalizeExamName(exam).includes("BILIRUBINA REFLEX")
      );

      if (reflex.length === 1) {
        return {
          success: true,
          exam: reflex[0],
          method: "catalog-special-bilirubin-reflex",
          concept: "BILIRUBIN_TOTAL"
        };
      }
    }

    if (
      specialConcept === "TSH" &&
      (q.includes("RIFLESS") || q.includes("REFLEX"))
    ) {
      const reflex = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return n.includes("TIREOTROPINA") && n.includes("REFLEX");
      });

      if (reflex.length === 1) {
        return {
          success: true,
          exam: reflex[0],
          method: "catalog-special-tsh-reflex",
          concept: "TSH"
        };
      }
    }

    if (
      specialConcept === "TSH" &&
      !q.includes("RIFLESS") &&
      !q.includes("REFLEX")
    ) {
      const standard = exams.filter(exam => {
        const n = normalizeExamName(exam);
        return (n.includes("TIREOTROPINA") || /\bTSH\b/.test(n)) &&
               !n.includes("REFLEX") && !n.includes("RIFLESS");
      });
      if (standard.length === 1) {
        return { success: true, exam: standard[0], method: "catalog-special-tsh-standard", concept: "TSH" };
      }
    }

    const compatibleExams = exams.filter(
      exam => specimenCompatible(query, exam)
    );

    const exact = compatibleExams.filter(
      exam => normalizeExamName(exam) === q
    );

    if (exact.length === 1) {
      return {
        success: true,
        exam: exact[0],
        method: "exact"
      };
    }

    const concept = getExamConcept(query);

    if (concept) {
      const conceptMatches = compatibleExams.filter(
        exam => getExamConcept(exam) === concept
      );

      if (conceptMatches.length === 1) {
        return {
          success: true,
          exam: conceptMatches[0],
          method: "concept",
          concept
        };
      }

      if (conceptMatches.length > 1) {
        return {
          success: false,
          reason: "ambiguous",
          query,
          concept,
          candidates: conceptMatches
        };
      }

      const specificCode = {
        FECAL_CALPROTECTIN: "90.12.A_0",
        GASTRIC_PARIETAL_ANTIBODIES: "90.48.1_0",
        H_PYLORI_ANTIBODIES: "90.84.8_4",
        GGT: detectSpecimen(query) === "URINE" ? "90.25.5_3" : "90.25.5_2",
        SODIUM: detectSpecimen(query) === "SERUM" ? "90.40.4_2" : "",
        POTASSIUM: detectSpecimen(query) === "SERUM" ? "90.37.4_2" : "",
        TSH: reflexTsh ? "90.41.8_0" : ""
      }[concept];
      if (specificCode) {
        const catalogEntry = findCatalogEntryByCode(specificCode);
        return {
          success: false,
          reason: catalogEntry ? "known_not_in_grid" : "not_found",
          query,
          catalogEntry
        };
      }
    }

    let search = q;

    if (EXAM_ALIASES[q]) {
      search = normalizeExamName(EXAM_ALIASES[q]);
    }

    const contains = compatibleExams.filter(
      exam => normalizeExamName(exam).includes(search)
    );

    if (contains.length === 1) {
      return {
        success: true,
        exam: contains[0],
        method: search === q ? "contains" : "alias"
      };
    }

    if (contains.length > 1) {
      return {
        success: false,
        reason: "ambiguous",
        query,
        candidates: contains
      };
    }

    const tokens = significantTokens(query);

    if (tokens.length) {
      const tokenMatches = compatibleExams.filter(exam => {
        const en = normalizeExamName(exam);
        return tokens.every(token => en.includes(token));
      });

      if (tokenMatches.length === 1) {
        return {
          success: true,
          exam: tokenMatches[0],
          method: "tokens"
        };
      }

      if (tokenMatches.length > 1) {
        return {
          success: false,
          reason: "ambiguous",
          query,
          candidates: tokenMatches
        };
      }
    }

    // Ultimo livello: catalogo regionale di laboratorio locale.
    const catalogMatch = matchCatalog(query);

    if (catalogMatch?.entry) {
      const gridMatches = gridMatchesCatalogEntry(
        catalogMatch.entry,
        query,
        exams
      );

      if (gridMatches.length === 1) {
        return {
          success: true,
          exam: gridMatches[0],
          method: "catalog",
          catalogEntry: catalogMatch.entry
        };
      }

      if (gridMatches.length > 1) {
        return {
          success: false,
          reason: "ambiguous",
          query,
          candidates: gridMatches,
          catalogEntry: catalogMatch.entry
        };
      }

      return {
        success: false,
        reason: "known_not_in_grid",
        query,
        catalogEntry: catalogMatch.entry
      };
    }

    return {
      success: false,
      reason: "not_found",
      query
    };
  }
