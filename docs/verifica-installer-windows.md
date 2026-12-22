# Verifica, firma e distribuzione per Windows

## Decisione attuale: installer e aggiornamento da 0.16.88

La distribuzione del Setup è stata autorizzata nuovamente dopo l'analisi Microsoft del campione ufficiale 0.16.83: nessuna rilevazione osservata dagli scanner Microsoft, ma il precedente blocco non è stato riprodotto. Non è un certificato di sicurezza e non si estende alle future build.

Il [workflow](../.github/workflows/release.yml) da 0.16.88 compila Setup EXE, ZIP aggiornamento e ZIP manuale, e [scansiona](../tools/scan_update_candidate.ps1) ogni file e i contenuti estratti, incluso il pacchetto incorporato, con Defender attivo e intelligence recente. La pubblicazione da main richiede test riusciti, report senza rilevamenti osservati, commit e hash corrispondenti e checksum di tutti e tre gli asset. I file non verificati non vengono pubblicati. Non si sovrascrivono release già esistenti. L’updater verifica origine HTTPS/GitHub, digest, versione e inventario; questi sono controlli di integrità, non Authenticode. Il Setup esistente è ancora non firmato. Non disattivare Defender, non creare esclusioni e non aggirare gli avvisi.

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

## Miglioramento futuro: firma e collaudo del Setup

- Preferire un installer standard con provenienza verificabile e privilegi minimi; mantenere sospesa la distribuzione di qualsiasi file rilevato o non verificato. Scegliere una firma Authenticode pubblicamente attendibile con identità dell’editore costante e timestamp RFC 3161 SHA-256. [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) consente Public Trust alle organizzazioni UE idonee; per identità individuale in Italia verificare invece una CA commerciale. [Basic](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-change-sku) è indicato da Microsoft a $9,99/mese; verificare prezzo locale, tasse e requisiti prima di assumere impegni.
- In un ambiente di distribuzione protetto, con approvazione e identità federata a privilegi minimi, firmare prima i componenti eseguibili distribuiti e infine il Setup. Non mettere chiavi o credenziali nel repo, non esporre la firma ai workflow di PR. Dopo la firma, verificare catena/policy Authenticode, timestamp e identità esatta dell’editore secondo configurazione protetta. Con SignTool usare `verify /pa /all /v /tw`: trattare ogni exit code non zero e l’assenza del timestamp come errore; controllare separatamente il firmatario atteso, non solo lo stato `Valid`. [Integrazione e timestamp Microsoft](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations).
- Generare digest solo dopo la firma, scansionare file esatti e contenuti, pubblicare solo gli stessi byte verificati. Test in VM: file corretto, hash errato, non firmato, timestamp mancante, editore diverso, rilevamento o scanner indisponibile. Nessuna pubblicazione se un controllo richiesto non passa. Solo a verifica positiva, testare installazione, aggiornamento e rollback in VM senza dati reali.
- La firma non garantisce [reputazione SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) immediata e non sostituisce la scansione antivirus. Per lo ZIP valutare in futuro una firma dell’inventario verificata nel client, separata dal digest GitHub. Questa nota non abilita la firma né autorizza il rilascio di file non verificati.
