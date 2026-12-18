<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark-light.png">
  <img src="https://raw.githubusercontent.com/qikairo7/dsh-reach/main/assets/wordmark.png" alt="DSH-Reach" width="300">
</picture>

### Search the web, read sources, and verify citations in DeepSeek Harness

[Quick start](#quick-start) · [Examples](#examples) · [Configuration and safety](#configuration-and-safety) · [Docs](#docs) · [简体中文](README.md)

</div>

DSH-Reach is a search and fetch plugin for DeepSeek Harness. It keeps the host `web_search` and `web_fetch` tools and connects them to multiple sources. Agents can search the web, read source text, and return links that users can verify.

- DSH-Reach works without keys by default. Keyless sources still have daily free quotas or server-side rate limits, and automatic routing adds no separate paid fallback.
- Search can add sources step by step, try providers in fast order, or combine results from multiple providers.
- Fetch tries a direct connection from the local machine first and uses cloud extraction when configured. Cloud fetch is off by default.

### DSHQ 99/100

The local DSHQ 2.1.3 gate scores this repository at 99/100 with `mock` runtime and `best-effort` isolation. This score does not prove real DSH compatibility. `compatibility` remains `untested`, and no compatibility matrix has run.

The gate uses a project patch for `@dshq/core` 2.1.3. The patch only adds `connection.authentication` to `DSH_SERVICES`. Unpatched DSHQ 2.1.3 reports that service as `graph/missing-service` and scores this package at 69/100. Run `pnpm check:dshq` to repeat the check. See the [project patch](https://github.com/qikairo7/dsh-reach/blob/main/patches/@dshq__core@2.1.3.patch) and the [official DSHQ repository](https://github.com/Seramys/dshq).

## Quick start

<!-- gen:facts start -->

Requires DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.
<!-- gen:facts end -->

Install from npm. `dsh plugin` forwards the command to pnpm in the current profile, so you do not need to install the plugin globally first.

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

`web` is an example profile. Replace it with your profile, run the command, and restart DSH. Open the plugin details page and confirm that DSH-Reach is enabled and cloud fetch is off.

### Verify the setup

Send this task in a new DSH session.

```text
Search for the DeepSeek Harness plugin installation documentation. Read the most relevant page and add source links after your conclusion.
```

When DSH-Reach is connected, the session returns search results, links that open the cited sources, and matching citations. Tool names or links alone do not prove that fetch succeeded.

## Examples

Search technical sources and check the claims:

```text
Check the Node.js versions supported by the current DSH release. Prefer official documentation and link each claim.
```

Read a specific page:

```text
Read https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md. Extract the installation, check, and commit steps. Keep commands unchanged.
```

## Configuration and safety

Search uses `auto`, fetch uses `fast`, and cloud fetch is off by default. See the [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md) for settings, defaults, and routing rules.

- The host credential store holds keys. The profile stores credential references and reads an environment variable only when the matching credential is unavailable. Saved keys are not shown again and do not enter cache keys or logs.
- Search terms and URLs leave the local machine only when the selected source runs the request. After you enable cloud fetch, DSH-Reach sends public URLs to the configured cloud sources.
- Cloud fetch rejects private addresses, domains that resolve to private addresses, links with credentials or signatures, login walls, and challenge pages. A safety rejection does not fall back to another cloud source.
- `DSH_WEB_HTTP_ALLOW_PRIVATE` is a debugging switch for direct fetch. It does not grant cloud access. Do not enable it for normal use.

See the [safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md) for outbound hosts and request contents. See the [operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md) for real setup and acceptance steps.

## Docs

- [Operations guide](https://github.com/qikairo7/dsh-reach/blob/main/docs/GUIDE.md)
- [Configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/CONFIGURATION.md)
- [Safety boundaries](https://github.com/qikairo7/dsh-reach/blob/main/docs/requirements/SAFETY.md)
- [Contributing](https://github.com/qikairo7/dsh-reach/blob/main/CONTRIBUTING.md)
- [Issues](https://github.com/qikairo7/dsh-reach/issues)

This project uses the [MIT License](https://github.com/qikairo7/dsh-reach/blob/main/LICENSE).
