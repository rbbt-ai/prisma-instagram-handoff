# Source and boundaries

Mirrors ads-app/src/{contract,meta-read,broker-action}.ts with .js imports.
Runtime binding is native-only; generic credential lifecycle remains CliOnly.
Fixed account act_648200324708229. Official API sources and acceptance limits
are in apps/ads-xone spec. Uses existing bounded Keychain collector; no ACL change.
New command has explicit read classification, schema, and generated SDK.
