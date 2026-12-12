# Adaptador de leitura Instagram

Cópia revisada do app instagram-thiago-v2, integrada estaticamente ao broker. Não carrega código fornecido pelo cliente. Origem em 13/10/2026, 39 testes locais. Alterações futuras precisam manter os testes dos dois pacotes.

[
  {
    "source": "app/src/contract.ts",
    "sha256": "2a6dd4f50cf2ff764a2117033bff83546498f5bda33487595a8f56870da7bcf7"
  },
  {
    "source": "app/src/meta-read.ts",
    "sha256": "29191e8b179ab937b532767aedf3315bd60bc1dac1fcdd0c45ddc7157459afe3"
  },
  {
    "source": "app/src/broker-action.ts",
    "sha256": "2dda09b56e20671014e82a3c72533caa801f026271b288c17f607f972197c906"
  }
]

## Stories — 29/10/2026

Fonte app 0.4.0, nove leituras GET. Stories conferidos no SDK oficial Meta
22.0.5. 61 testes/458 asserts do app e 154 testes do runtime aprovados.
Sete checks pelo alias QA passaram com dados fictícios. Candidato preparado,
ativação e prova real pendentes. Leitor de Keychain e política não alterados.

```json
[
  {
    "source": "app/src/contract.ts",
    "sourceSha256": "7e1917d079386b0e7d89e64e8b240dc4e3253d2cd47a47043685a80c84d9c086",
    "nativeSha256": "40d9baebf156903d70360cfdcb6ba53b0f64f0cb9fac72705bcd686d0ba2448c"
  },
  {
    "source": "app/src/meta-read.ts",
    "sourceSha256": "db718a129f3db27f5cd5c32153514e43003e037ef5cd2a52f53a49bced17ced5",
    "nativeSha256": "6b548536885f9f2abddb92fa296c6f3e28c4e86e0eb5f08edcf6f3e222c1b7bb"
  }
]
```


## Conta e mídia — 24/11/2026

Fonte0.5.0, 13 leituras nativas GET, 19 operações de domínio. Quatro operações novas: account.insights, audience.followers, media.details e media.children. Stories adiado pelo operador; fonte/candidato anteriores preservados. 84 testes do app (711 asserts), 144 testes de regressão nativa e13 de credentials CLI passaram com fixtures; typechecks/build/SDK sem drift. Instalação, restart e homologação real não executados. Nenhum leitor, ACL, política ou identidade alterado.

```json
[
  {
    "source": "app/src/contract.ts",
    "sourceSha256": "384cd0b36bb6a565164920082eed3493a1568d205c6e6f88b731f883f607eb55",
    "nativeSha256": "1852dda86554408b525f2e6c5457efe632b964c4ccd9412edff58fbb20275bd0",
    "normalizedParity": true
  },
  {
    "source": "app/src/meta-read.ts",
    "sourceSha256": "3e30aead5dcf448631de82c7eec30943c681bcca82128833220052eea50698e3",
    "nativeSha256": "fc78b73f01a181fdd98315ff77e1e61f4897f6c3e2dbd299f4ec28ba16ce9074",
    "normalizedParity": true
  }
]
```


## Demografia e análises — 24/11/2026

Fonte 0.6.0, 24 operações de domínio e 16 leituras nativas GET. audience.insights, media.recent e analytics.recent no broker; analytics.engagement e analytics.hashtags derivadas no app. 101 testes app/892 asserts, 147 testes nativos/621 asserts e 13 testes credentials CLI/55 asserts passaram. Typechecks, build e SDK passaram. Nenhuma instalação, reinício, mudança de credencial ou consulta Meta nesta entrega. Stories adiado. Prova real continua pendente.

```json
[
  {
    "source": "app/src/contract.ts",
    "sourceSha256": "fbbddb37123193170a00953ec9ae7720dde0bfb3eacbffbc83383a7ee61c4045",
    "nativeSha256": "eddfe41724d61dd5328bf2b9c7ac03e05fc9f76ddf00918c4d2106468b4ad276",
    "normalizedParity": true
  },
  {
    "source": "app/src/meta-read.ts",
    "sourceSha256": "294ef47c9f3a321f47d89e51fd0201577575c4951a4b5d84b9134376532188eb",
    "nativeSha256": "6810606026219500a503ffd3d22939a8e59c495560f8eff818fc55789fc9a5e3",
    "normalizedParity": true
  }
]
```
