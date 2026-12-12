# Registro no host — referência do runtime de origem

Na origem, `src/cli/commands/index.ts` exporta as classes por estes módulos:

```ts
export * from "./instagram-prisma-campaign.js";
export * from "./instagram-prisma.js";
export * from "./instagram-rbbt.js";
export * from "./instagram-thiago-v2.js";
export * from "./meta-ads-xone.js";
```

Integrar pelo mecanismo equivalente da versão do destino e regenerar registry/SDK/OpenAPI. Não substituir o index completo. Os decorators definem os comandos sob `credentials`; os aliases dos apps apontam para seus próprios CLIs.

Há também um patch local opcional de diagnóstico em `src/cli/remote-gateway.ts`: para a operação exata `credentials instagram-thiago-v2 read`, outcome `failed`, code `PROVIDER_RESPONSE_INVALID`, permite somente três mensagens locais conhecidas:

- Coleção da Meta inválida ou acima do limite.
- Filho de carrossel inválido.
- Resposta da Meta fora do formato esperado.

O patch melhora diagnóstico e não amplia permissões nem libera corpo bruto da Meta. Reaplicar apenas se compatível com o catálogo de erros do destino; não exportar mensagens arbitrárias do provider.

As fontes em `development/prisma-variants-native/` devem ser tratadas como overlay experimental para o diretório `credentials/providers/instagram-prisma` do host, apenas após revisão; não são uma extensão standalone. Não misturar o `campaign.ts` experimental com os textos fixos da release sem decisão explícita.
