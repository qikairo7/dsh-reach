# Guide

English | [中文](GUIDE.md)

This guide walks you through installing the plugin, supplying credentials, turning on login-backed sources, raising the summary limit, and upgrading. Each step ends with something you can see. For field meanings, defaults, and routing rules, see the [configuration reference](CONFIGURATION.en.md).

## Install the plugin

Check the version range in the Install section of the [README](README.en.md) first.

1. From source. Run these three commands in a terminal, in order.

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach && pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

You see all three commands exit successfully. The install may print one peer dependency warning. The host provides cordis and dsh-web, so you can ignore it.

2. Or install the tarball from a Release. Run `dsh plugin --profile web add <path-to-tarball>`.

You see the same success message.

3. Restart DeepSeek Harness. Open "Plugins > Installed plugins".

You see DSH-Reach in the list.

4. Open the DSH-Reach details page. Look at "Backends and credentials".

You see one row per source.

Let an agent install it instead. Send this to an agent that already runs DeepSeek Harness:

> Install DSH-Reach from source: git clone https://github.com/qikairo7/dsh-reach.git, run pnpm install --frozen-lockfile in the checkout, then run dsh plugin --profile web add ., restart DeepSeek Harness, and confirm DSH-Reach shows up under Plugins > Installed plugins with its details page opening.

You see the agent confirm the restart and the details page opening.

## Supply credentials

Open the "Backends and credentials" card on the details page. You see one row per backend. Rows that use a key have a key box.

1. Paste each provider key into its key box. Save.

You see the key box empty again. A stored key is never shown back. That is normal. A new entry overwrites the old one.

2. Paste the whole cookie string from your browser into the cookie box for `x`, `bilibili`, or `xhs`. Keep it on one line. Keep the semicolons and spaces as they are.

You see the save succeed. A single value from the cookie fails authentication.

3. Click the verify button on a row. Search rows say "Verify search". Fetch-only rows say "Verify fetch".

You see the row status change to "Search verified" or "Fetch verified".

4. Click "Check quota" on a row that has the button.

You see the remaining quota. Rows without the button have no public quota endpoint.

5. Need several keys for one backend? Fill one box per key.

You see the verification reply name the slot that answered. When key 1 is wrong and key 2 answers, the row does not look as if the key you just entered worked.

In CI, skip the boxes and set the matching environment variable instead. You see a key entered in the interface win over the variable. Resolution order is described in the [configuration reference](CONFIGURATION.en.md).

When a save is rejected, the page shows an error line. The line names the case if the page can tell cases apart. Otherwise it only asks you to check the values. A decimal typed into a whole-number field is marked invalid on the spot. Save stays disabled. That line belongs to the current visit of the page. Closing clears it. Editing a field or a successful save clears it too.

## Turn on login-backed sources

1. Turn on the switch for X, Bilibili, or Xiaohongshu on the settings page.

You see the switch on.

2. Paste the whole signed-in cookie from your browser into the matching cookie box. Save.

You see the save succeed.

3. Send a query with the site operator. Use `site:x.com` for X, `site:bilibili.com` for Bilibili, and `site:xiaohongshu.com` for Xiaohongshu.

You see results from that site. A query with no operator never takes this path. The operator does nothing while the source is off.

These sources carry terms risks. The [security notes](docs/requirements/SAFETY.en.md) state them.

## Raise the web_search summary limit

The per-result summary limit belongs to `searchSummaryMaxChars` in the host package `dsh-tool-web`. It defaults to 800 characters, subject to the host documentation. The same package's `fetchMaxOutputChars` defaults to 200,000, subject to the host documentation. It is a separate setting. The `maxSnippetChars` field on this plugin's settings page controls the summary length the plugin feeds into its results. It cannot raise the tool output limit.

1. Get the current list. Run `dsh <profile> --dump-config`. Find `- id: preset-standard` in the output.

You see the preset-standard entry.

2. Copy its whole `plugins` section into the profile's `cordis.patch.yml`. Or copy it into the file that `--patch` names.

You see the whole preset-standard entry in your file.

3. Set the `tool-web` entry's `config` as below. 2000 is the limit you want.

```yaml
- id: preset-standard
  config:
    plugins:
      # Copy the rest from --dump-config; only the tool-web entry is shown here.
      - id: tool-web
        name: '@deepseek-ai/dsh-tool-web'
        config:
          fetch: true
          searchTimeoutMs: 60000
          searchSummaryMaxChars: 2000
```

You see the new line inside the tool-web entry.

Patching by id replaces the whole key. When you write `config` for that entry, the entire `plugins` section is replaced by your version. Old children unload first. Nothing is deep-merged item by item. Copy the preset's whole `plugins` list across. Change only the `tool-web` entry.

4. Verify the result. Run `dsh web --patch ./cordis.patch.yml --dump-config`. This starts no instance.

You see `searchSummaryMaxChars: 2000` under the `tool-web` entry of `- id: preset-standard`.

5. Restart the instance.

You see the new limit in effect.

Layers compose in this order. Each bundle's patch comes first. Then the profile's own `cordis.patch.yml`. After that comes `$DSH_HOME/cordis.patch.yml`. It is machine-wide and overrides the profile layer. `$DSH_HOME` defaults to `~/.dsh`. Command-line `--patch` files stack last, in argument order. The layer that comes later wins.

## Upgrade

1. Before you upgrade DeepSeek Harness itself, check the version range in the Install section of the README.

You see your version inside the range.

2. Run `git pull` in the checkout. Run `dsh plugin --profile web add .` again.

You see the success message.

3. Restart DeepSeek Harness. Open the details page to confirm.

You see DSH-Reach still in the list. Its details page opens.
