# Contributing to DSH-Reach

English | [中文](CONTRIBUTING.md)

DSH-Reach adds search and fetch backends to DeepSeek Harness. This guide covers three things: how to report a problem, how to run the repository locally, and where a change goes next.

## Ways to contribute

- Report a bug with the [bug report template](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml). Include the steps to reproduce and your environment.
- Request a feature with the [feature request template](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml). Describe the use case and the expected behavior.
- Improve the documentation. Open a pull request, or open an issue naming the page and the sentence.
- Contribute code. Fix a bug, add a feature, or improve performance. Set up the local environment first.

For a usage question, read the [configuration reference](CONFIGURATION.en.md) first.

## Set up a local development environment

Fork the repository, then clone your fork:

```bash
git clone https://github.com/YOUR_USERNAME/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

Checks and merge conditions are in the [contributing rules](docs/rules/CONTRIBUTING.en.md). To try the plugin inside DeepSeek Harness, follow the Install section in the [README](README.en.md).

## Where to go

- The submit flow and commit rules are in the [contributing rules](docs/rules/CONTRIBUTING.en.md).
- Report security issues through [Security](.github/SECURITY.en.md). Do not open a public issue for a vulnerability.
- The code of conduct is in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- The license is in [LICENSE](LICENSE).
