# LITE V97 — Windows driver qualification evidence, 2026-12-15

Run: v97-20261215-2245. Device-reported PowerShell Prepare and Test receipts: exit 0. Read-only log retrieval checked the stored SHA-256 against the test receipt before listing all nine successful tests.

- Driver SHA-256: 9F82EC909CFD7944ADAE75C8F0BA725C1AD5F1C2A1E5D14BE28690579342DC86
- Test SHA-256: A4EBBEBFC3B1BA2BB8FC03F23091432C545452985E6BAA3F7C21CEF22B35B520
- Go 1.27.5 windows/amd64 SHA-256: CD2B16395B939317E74E2237612EBD7A95CCA6D423427F71905FB26341CDB109
- stdout SHA-256: 7BDFD92ECA1B7D639676BB7743ACC0406E8971DFEEF8A6A7C80DB87B8CAEF9CB
- stderr SHA-256: E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855

Nine focused driver tests passed: uncertain TRY_ONCE, AFTER requires verified terminal receipt, BEFORE replay refusal, missing trust roots, signed three-phase exchange, uncertain BEFORE, signed unavailable BEFORE, signed never-admitted receipt, distinct pinned proof keys.

Scope: isolated sources, synthetic tests only. Device assertion, not independent attestation of live action. Production listener registration, runtime driver registration, trusted live journal/key integration and physical acceptance remain unqualified. Full suite and vet require separate evidence.
