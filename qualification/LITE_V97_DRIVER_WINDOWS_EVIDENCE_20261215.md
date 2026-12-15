# LITE V97 — Windows driver qualification evidence, 2026-12-15

Run: v97-20261215-2245. Device-reported PowerShell Prepare and Test receipts: exit 0. Read-only log retrieval checked the stored SHA-256 against the test receipt before listing all nine successful tests.

- Driver SHA-256: 9F82EC909CFD7944ADAE75C8F0BA725C1AD5F1C2A1E5D14BE28690579342DC86
- Test SHA-256: A4EBBEBFC3B1BA2BB8FC03F23091432C545452985E6BAA3F7C21CEF22B35B520
- Go 1.27.5 windows/amd64 SHA-256: CD2B16395B939317E74E2237612EBD7A95CCA6D423427F71905FB26341CDB109
- stdout SHA-256: 7BDFD92ECA1B7D639676BB7743ACC0406E8971DFEEF8A6A7C80DB87B8CAEF9CB
- stderr SHA-256: E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855

Nine focused driver tests passed: uncertain TRY_ONCE, AFTER requires verified terminal receipt, BEFORE replay refusal, missing trust roots, signed three-phase exchange, uncertain BEFORE, signed unavailable BEFORE, signed never-admitted receipt, distinct pinned proof keys.

Scope: isolated sources, synthetic tests only. Device assertion, not independent attestation of live action. Production listener registration, runtime driver registration, trusted live journal/key integration and physical acceptance remain unqualified. Full suite: device-reported exit 0 on the same isolated snapshot, five Go packages passed (via-lite 103.362s, brokerproof 3.607s, closurecontract 0.411s, cmd/qualification-gate 0.388s, demandpolicy 3.310s). stdout SHA-256 A819CF26846673F827AA156C394766F60EF5986576FFDCE0C767D47AFA067B6E; stderr empty (SHA-256 E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855). Vet and Windows/amd64 build: device-reported exit 0 for each on the isolated snapshot, no stdout or stderr. Unsigned review executable (not installed or executed) SHA-256 A0AEAE4DA440AE6ECBFBA7C1575561D132445DD4C8955B58DF501651EDF1C602. Race detector remains unqualified for this snapshot.

Automated Full stage (`408727f98f08c56e41f2e4de9fd6a0f2319773f2` script revision): device-reported PASS, exit 0, same compiler/driver/test SHA-256, five required packages checked by the script. stdout SHA-256 08EA32F1ECC00295FC1B33947164504BB030A334B2329959722B21D2735764DB; stderr empty. Run v97-20261215-2245, completed 2026-12-15T22:53:38.8892796Z. No live action performed.
