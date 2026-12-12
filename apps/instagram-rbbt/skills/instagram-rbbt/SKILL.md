---
name: instagram-rbbt
description: Consulta o perfil, publicações, comentários e métricas do Instagram autorizado @rbbtlab. Somente leitura; não opera outras contas ou anúncios.
---

# Instagram Rbbt

Use `ravi apps show instagram-rbbt --json` e `ravi apps check instagram-rbbt --json` antes de operar. Comandos e limites completos: `ravi instagram-rbbt --help` e help da operação.

- `ravi instagram-rbbt health --json`: metadados locais, não prova acesso à Meta.
- `ravi instagram-rbbt health --remote --json`: identidade real.
- `ravi instagram-rbbt profile --json`
- `ravi instagram-rbbt feed --limit 3 --json`
- `ravi instagram-rbbt post last --json`
- `ravi instagram-rbbt post comments <post-id> --limit 3 --json`
- `ravi instagram-rbbt post insights <post-id> --json`
- `ravi instagram-rbbt overview --json`

Contas fixas e separadas; não substituir Thiago/X-One, não usar ID arbitrário. Token nunca sai do broker. AUTH_* exige revisão de conexão; ACCOUNT_MISMATCH/MEDIA_NOT_OWNED exige parar, não fallback. Cadastro local é função do operador. Use somente próximo cursor devolvido; ausência de métrica é null. Stories, anúncios, histórico e escrita não fazem parte deste app. Não confundir teste simulado ou manifesto válido com homologação real.
