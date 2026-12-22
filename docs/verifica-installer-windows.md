# Verifica, firma e distribuzione per Windows

## Decisione attuale: v0.16.85 solo aggiornamento

La pipeline pubblica soltanto `segretario-mmg-update.zip` e il suo checksum, senza Setup EXE o ZIP di avvio manuale; il canale è autorizzato nel [controllo di versione](../tools/check_release.py). Il [workflow](../.github/workflows/release.yml) può distribuire solo da main dopo i test. Compila il solo ZIP di aggiornamento e [scansiona](../tools/scan_update_candidate.ps1) l’archivio e i file estratti con Defender in modalità attiva; il report registra motore, definizioni, commit e hash. La pubblicazione richiede `no_detection_observed`, l’identità dei byte scansionati e la corrispondenza del checksum; se una release esiste non sovrascrive i suoi asset. Una scansione senza rilevamenti descrive quel campione in quell’ambiente; non certifica un altro binario o computer. Lo [script updater](../installer/runtime/Update.ps1) verifica origine HTTPS/GitHub, digest dell’asset, versione e inventario dei singoli file: sono controlli di integrità, non Authenticode.

L’[EXE storico di v0.16.83](https://github.com/1702micky/segretariommg/releases/tag/v0.16.83) non è il nuovo ZIP. Il vecchio launcher estrae un pacchetto incorporato ed esegue script; non attribuire il rilevamento a questo comportamento senza evidenze. Non distribuire, utilizzare o consigliare come alternativa un EXE segnalato e ancora non chiarito. Non disattivare Defender, non creare esclusioni e non aggirare gli avvisi.

## Verifica ripetibile, senza eseguire il file segnalato

1. Da **Sicurezza di Windows → Protezione da virus e minacce → Cronologia della protezione** annotare detection esatta, file interessato, azione, orario UTC e versione di Windows, del motore e delle definizioni. Un avviso SmartScreen di app sconosciuta è distinto da un rilevamento antivirus in cronologia; se mancano le evidenze, scrivere «non identificato».
2. Ricondurre il file all’asset ufficiale, al tag e al commit. Se la copia è in quarantena, non ripristinarla: verificare una copia ufficiale in una VM separata senza dati clinici. Confrontare digest del file con il digest GitHub per lo stesso asset. Per il Setup EXE usare i comandi sotto: leggono il file, non avviano l’installer. Un hash uguale identifica i byte, non garantisce innocuità; una firma valida identifica il firmatario, non esclude rilevamenti.
3. Scansionare i byte esatti con Defender attivo e intelligence aggiornata, senza alterare la protezione. Registrare motore, definizioni, hash ed esito; un codice di uscita positivo da solo non distingue assenza di malware da rimozione riuscita, verificare anche la cronologia/rilevamenti. Se identità, firma prevista o risultato non sono verificabili, oppure il prodotto rileva il file, fermare la distribuzione e l'installazione in attesa di chiarimento.

```powershell
$asset = '.\SegretarioMMG-Setup-0.16.83.exe'
Get-FileHash -LiteralPath $asset -Algorithm SHA256
$sig = Get-AuthenticodeSignature -LiteralPath $asset
$sig | Select-Object Status, StatusMessage,
  @{n='Publisher';e={$_.SignerCertificate.Subject}},
  @{n='Timestamp';e={$_.TimeStamperCertificate.Subject}}
```

## Sospetto falso positivo su un vecchio EXE

Solo dopo autorizzazione esplicita, usare il [portale Microsoft per l’analisi dei file](https://www.microsoft.com/en-us/wdsi/filesubmission) come **Software developer**. Preparare: file ufficiale esatto, hash SHA-256, URL release, commit, esatto nome del rilevamento (se disponibile), prodotto/versione e breve spiegazione del comportamento previsto. Inviare solo quel binario, mai PDF clinici, archivi della cartella del medico o schermate con dati personali. Se il nome non è disponibile, dichiararlo; non inventare un falso positivo né assumere che sia la stessa rilevazione di un altro asset. Conservare l’ID di invio e attendere l’esito di Microsoft. Nessun invio o acquisto è implicito in questa procedura.

## Futuro canale Setup: decisione separata

- Preferire un installer standard con provenienza verificabile e privilegi minimi; mantenere il Setup sospeso finché la distribuzione non è rivalutata. Scegliere una firma Authenticode pubblicamente attendibile con identità dell’editore costante e timestamp RFC 3161 SHA-256. [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) consente Public Trust alle organizzazioni UE idonee; per identità individuale in Italia verificare invece una CA commerciale. [Basic](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-change-sku) è indicato da Microsoft a $9,99/mese; verificare prezzo locale, tasse e requisiti prima di assumere impegni.
- In un ambiente di distribuzione protetto, con approvazione e identità federata a privilegi minimi, firmare prima i componenti eseguibili distribuiti e infine il Setup. Non mettere chiavi o credenziali nel repo, non esporre la firma ai workflow di PR. Dopo la firma, verificare catena/policy Authenticode, timestamp e identità esatta dell’editore secondo configurazione protetta. Con SignTool usare `verify /pa /all /v /tw`: trattare ogni exit code non zero e l’assenza del timestamp come errore; controllare separatamente il firmatario atteso, non solo lo stato `Valid`. [Integrazione e timestamp Microsoft](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations).
- Generare digest solo dopo la firma, scansionare file esatti e contenuti, pubblicare solo gli stessi byte verificati. Test in VM: file corretto, hash errato, non firmato, timestamp mancante, editore diverso, rilevamento o scanner indisponibile. Nessuna pubblicazione se un controllo richiesto non passa. Solo a verifica positiva, testare installazione, aggiornamento e rollback in VM senza dati reali.
- La firma non garantisce [reputazione SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) immediata e non sostituisce la scansione antivirus. Per lo ZIP valutare in futuro una firma dell’inventario verificata nel client, separata dal digest GitHub. Questa nota non abilita la firma, non riattiva Setup e non modifica il canale 0.16.85.
