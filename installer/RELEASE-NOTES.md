Segretario MMG 0.16.79

- Segretario MMG regola i thread di calcolo di Ollama in base al PC. Usa il numero di processori logici rilevato da Chrome meno due, con un minimo di un thread.
- Su un PC con 10 processori logici richiede 8 thread. Se il numero non è disponibile, resta attiva la scelta automatica di Ollama.
- La modifica vale solo per le richieste di Segretario MMG e lascia invariate le impostazioni generali di Ollama.
