<p align="center">
  <img src="images/icon.png" width="96" alt="DepCart icon">
</p>

<h1 align="center">DepCart</h1>

<p align="center">
  <b>Search 10 package registries from one VS Code sidebar. Spot abandoned packages, see what breaks before you upgrade, get the install command your project expects, and get a badge when a package you watch has a new version.</b>
</p>
<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=djain912.depcart"><img src="https://vsmarketplacebadges.dev/version-short/djain912.depcart.svg?label=VS%20Code%20Marketplace&colorB=007ACC" alt="VS Code Marketplace version"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=djain912.depcart"><img src="https://vsmarketplacebadges.dev/installs-short/djain912.depcart.svg" alt="Marketplace installs"></a>
  <a href="https://marketplace.visualstudio.com/items?itemName=djain912.depcart&ssr=false#review-details"><img src="https://vsmarketplacebadges.dev/rating-short/djain912.depcart.svg" alt="Marketplace rating"></a>
  <a href="https://www.producthunt.com/products/depcart?utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-depcart"><img src="https://img.shields.io/badge/Product%20Hunt-DepCart-DA552F?logo=producthunt&logoColor=white" alt="DepCart on Product Hunt"></a>
  <a href="https://github.com/Djain912/depcart/releases/latest"><img src="https://img.shields.io/github/v/release/Djain912/depcart?label=release" alt="Latest release"></a>
  <a href="https://github.com/Djain912/depcart/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Djain912/depcart/ci.yml?branch=main&label=tests" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Djain912/depcart" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/VS%20Code-1.90%2B-007ACC" alt="VS Code 1.90 or newer">
  <a href="https://linkedin.com/in/darshanjain912"><img src="https://img.shields.io/badge/LinkedIn-Djain912-0A66C2" alt="Djain912 on LinkedIn"></a>
  <a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-73C991" alt="Pull requests welcome"></a>
</p>

<p align="center">
  <a href="https://djain912.github.io/depcart/"><b>Website</b></a> ·
  <a href="https://github.com/Djain912/depcart/releases/latest"><b>Download the .vsix</b></a> ·
  <a href="https://marketplace.visualstudio.com/items?itemName=djain912.depcart"><b>VS Code Marketplace</b></a>
</p>

<!-- video:start -->
<p align="center">
  <a href="https://djain912.github.io/depcart/#video"><img src="images/launch-poster.jpg" width="820" alt="Play the 30-second DepCart video: search ten registries, spot abandoned packages, see breaking changes, get the right install command, and watch packages for new versions"></a>
  <br>
  <sub><b><a href="https://djain912.github.io/depcart/#video">Watch the 30-second video, with sound</a></b> · or <a href="https://github.com/Djain912/depcart/raw/main/docs/assets/depcart-launch.mp4">download the MP4</a></sub>
</p>
<!-- video:end -->

---

Adding one dependency usually means a pile of browser tabs: the registry page, the GitHub repo to check it's still maintained, the changelog to see what broke in the new major, and a search for whether this project uses npm or pnpm, pip or uv. **DepCart puts all of that in one VS Code sidebar.** Search ten registries at once, see which packages are healthy, read the breaking changes before you pick a version, copy or run the exact command your project's tools expect, and get a badge when a package you watch has a new version.

> **New in 0.0.6: watch packages.** Click the bell next to a package and DepCart checks it for new versions every few hours. When one is out, a badge appears on the DepCart icon and the **Watched packages** list says what's new. Click it to see what changed. No pop-ups. ([All changes](CHANGELOG.md))

## Highlights

- **Ten registries, one search.** npm, PyPI, Go, crates.io, Maven Central, NuGet, RubyGems, Packagist, pub.dev and Hex, grouped by language.
- **Spot abandoned packages.** Downloads, last release and last commit under every result. Archived, deprecated and stale packages are flagged.
- **See what breaks before you upgrade.** The breaking changes and release notes of the version you pick, right under the version picker.
- **The command your project expects.** `pnpm-lock.yaml` means `pnpm add`, `uv.lock` means `uv add`. One command per language: copy it or run it in a terminal.
- **Watch packages for new versions** *(new)*. An update notifier for the packages you pick: a badge on the DepCart icon tells you when one has a new version.
- **Free, open source and private.** No account, no telemetry, and it works in Restricted Mode.

<p align="center">
  <img src="images/demo.gif" width="720" alt="DepCart in VS Code: searching for zod with package health, the breaking changes of React 19, the pnpm command detected from pnpm-lock.yaml, and a badge when a watched package has a new version">
</p>

> **DepCart is new and grows with your feedback.** Tell me what's missing or broken with the **Feedback** link at the bottom of the sidebar, [open an issue](https://github.com/Djain912/depcart/issues/new/choose), or [contribute](CONTRIBUTING.md). New registries and install tools are especially welcome.

## Features

- **Ten registries, one search box.** npm, PyPI, Go modules, crates.io, Maven Central, NuGet, RubyGems, Packagist, pub.dev and Hex. Toggle languages with one click; the ones your project uses are switched on automatically.
- **Clean, grouped results.** Results are grouped by language with registry logos, the top 3 per group, and "Show more" when you want the rest. Exact name matches rise to the top.
- **Package health at a glance.** Every result shows how widely it's used (monthly or all-time downloads, or how many packages depend on it), when it was last released and when its repository last got a commit. Deprecated packages, archived repositories and packages with no release or commit in over 2 years are flagged, so abandoned libraries stand out before you add them. Hover for exact numbers and dates.
- **Every version, not just the latest.** Pick any published version from a dropdown, grouped by major version (`4.x`, `3.x`); stable releases come first so hundreds of nightly builds don't bury them.
- **What changed, right next to the version.** Under each version picker, DepCart shows the breaking changes of that major version (for example "Breaking changes in 15.0.0") and the release notes of every release up to the one you picked, so you don't need a changelog tab open. Migration guides linked from the notes are one click away, and if you pick an older major, a "5.x is out" link takes you to the latest one. Notes come from the project's GitHub, GitLab or Codeberg releases, or from its changelog file (`CHANGELOG.md`, `HISTORY.md`, ...) when it doesn't publish releases.
- **Watch the packages you care about** *(new in 0.0.6)*. Click the bell next to a package in **Selected** and DepCart checks it for new versions every few hours, in the background. When one is out, a badge appears on the DepCart icon, and the **Watched packages** list in the sidebar says what's new ("react 19.0.0 is out, a new major version"). Click it to see what changed. Only the packages you pick are watched, and there are no pop-ups.
- **One command per language, never mixed.** npm packages and Go modules end up in separate commands, each ready to copy or run.
- **Every install tool a language offers.** Switch with one click, and DepCart remembers your choice per project.
- **Knows your project.** `pnpm-lock.yaml` means pnpm, `uv.lock` means uv, `[tool.poetry]` means poetry, a Flutter `pubspec.yaml` means `flutter pub add`, and so on.
- **Open any package's page.** Click a name to open it on the official registry website.
- **Run it for you.** "Run in terminal" opens a terminal in your project folder and runs the command.
- **One click away.** The DepCart icon sits in the Activity Bar, even in Restricted Mode, and **DepCart: Search Packages** in the Command Palette jumps straight to the search box (bind it to a key if you like).
- **Search that keeps working.** If a registry's own search is slow, down or finds nothing, DepCart falls back to the [ecosyste.ms](https://ecosyste.ms) package index. Optional AI suggestions (through VS Code's language model API, for example GitHub Copilot) help when nothing matches, and every suggestion is checked against the real registry before you see it.
- **Safe by design.** Package names and versions are validated before they reach a command, so a malicious package name can't inject shell syntax or extra flags.

## Screenshots

| Search and health | What breaks | Install | Watched packages |
|:---:|:---:|:---:|:---:|
| <img src="images/screenshot-search.png" width="200" alt="Search results grouped by language, with downloads, last release and last commit, and an archived package flagged"> | <img src="images/screenshot-release-notes.png" width="200" alt="The breaking changes of React 19 under the version picker"> | <img src="images/screenshot-install.png" width="200" alt="One install command per language, detected from pnpm-lock.yaml and pyproject.toml"> | <img src="images/screenshot-watched.png" width="200" alt="Watched packages with new versions, and a badge on the DepCart icon"> |

## Supported registries and tools

| Language | Registry | Install tools |
|---|---|---|
| JavaScript / TypeScript | npm | `npm install`, `yarn add`, `pnpm add`, `bun add`, `deno add` |
| Python | PyPI | `pip install`, `uv add`, `poetry add`, `pipenv install`, `pdm add` |
| Go | Go module proxy | `go get` |
| Rust | crates.io | `cargo add` |
| Java / Kotlin | Maven Central | Maven `<dependency>`, Gradle Kotlin, Gradle Groovy (build-file snippets) |
| .NET | NuGet | `dotnet add package`, `paket add`, `<PackageReference>` snippet |
| Ruby | RubyGems | `gem install`, `bundle add` |
| PHP | Packagist | `composer require` |
| Dart / Flutter | pub.dev | `dart pub add`, `flutter pub add` |
| Elixir | Hex | `mix.exs` deps snippet |

## Install

- **VS Code Marketplace:** search for **DepCart** in the Extensions view, or open [the Marketplace page](https://marketplace.visualstudio.com/items?itemName=djain912.depcart).
- **From a .vsix:** download `depcart-<version>.vsix` from the [latest release](https://github.com/Djain912/depcart/releases/latest) (or the [website](https://djain912.github.io/depcart/)), then in VS Code open the Extensions view, click **...** and choose **Install from VSIX...**, or run:

  ```bash
  code --install-extension depcart-0.0.8.vsix
  ```

## How to use

1. Click the **DepCart** icon in the Activity Bar (or run **DepCart: Search Packages**).
2. Type a package name (or part of one). Use the logo toggles to choose which languages to search.
3. Check the health line under each result (downloads, last release, last commit), then press **+** next to each package you want. Click a name to open its page first.
4. Under **Selected**, pick a version for each package (the latest release is chosen for you). The line under it says what changed: click it to see the breaking changes of that major version and the release notes up to your version.
5. Under **Install**, pick the tool if you need a different one, then **Copy** or **Run in terminal**.
6. Optional: click the bell next to a package to watch it. When a new version comes out, the DepCart icon shows a badge; open the sidebar and click the package under **Watched packages** to see what changed. Use the buttons on a package to mark it as seen or stop watching it.

### How the install tool is chosen

DepCart looks at the top level of your workspace folder:

| Found | Tool |
|---|---|
| `package-lock.json` / `yarn.lock` / `pnpm-lock.yaml` / `bun.lock` / `deno.json`, or `"packageManager"` in `package.json` | npm / yarn / pnpm / bun / deno |
| `uv.lock` or `[tool.uv]`, `poetry.lock` or `[tool.poetry]`, `Pipfile`, `pdm.lock` or `[tool.pdm]` | uv, poetry, pipenv, pdm (otherwise pip) |
| `Gemfile` | bundler (otherwise gem) |
| `paket.dependencies` | Paket (otherwise dotnet CLI) |
| `pom.xml`, `build.gradle.kts`, `build.gradle` | Maven, Gradle Kotlin, Gradle Groovy |
| `pubspec.yaml` with `sdk: flutter` | flutter (otherwise dart) |

Pick a different tool in the Install section at any time; DepCart remembers it for that workspace.

### When a tool isn't installed

DepCart checks whether the program a command needs (npm, pnpm, uv, cargo, go, ...) is on your PATH, without running anything. If it isn't, the Install section says so, with a link to the tool's official install guide. When your project doesn't require that tool, it also offers one you do have installed. **Run in terminal** checks again before running and asks what to do instead of failing with "command not found". If only `pip3` is installed, the command uses `pip3`. If you've just installed a tool, restart VS Code so it sees the new PATH.

## Privacy and network use

DepCart has no servers of its own and collects no telemetry.

- **Search text** goes to the registries you have switched on (npm, PyPI, pkg.go.dev and the Go module proxy, crates.io, Maven Central, NuGet, RubyGems, Packagist, pub.dev, Hex) and to [packages.ecosyste.ms](https://packages.ecosyste.ms), the backup search index.
- **Package health** (downloads, last release, last commit, deprecated and archived flags) comes from the [ecosyste.ms](https://ecosyste.ms) package index: DepCart sends it the names of the results on screen. Answers are kept in memory for 30 minutes. The index updates daily, so a release from the last day may not show yet. Maven Central's release dates aren't shown because the index's are out of date.
- **Release notes** for the packages you select: DepCart sends the package name to the ecosyste.ms package index to find its source repository, reads that repository's release notes from the [ecosyste.ms repository index](https://repos.ecosyste.ms), and, when the notes aren't there, downloads its changelog file from the repository host (raw.githubusercontent.com, gitlab.com or codeberg.org). Answers are kept in memory for 30 minutes. Release notes are shown as plain text: HTML and images in them are left out, and links open only after VS Code asks you.
- **Watched packages:** every few hours (6 by default), DepCart asks the registry of each package you watch for its latest version. Nothing is checked while you watch no packages. The list of watched packages is kept in VS Code's storage on your machine, and Settings Sync carries it to your other machines if you use it.
- **AI suggestions** (only when the registries find nothing, or when you click "Ask AI") send your search text to the language model you use in VS Code, such as GitHub Copilot. VS Code asks for your permission the first time. Turn it off with the `depcart.aiFallback` setting.
- **Python fallback search** may download PyPI's official list of project names once (about 10 MB) and cache it for 7 days in VS Code's extension storage.
- **Your project files never leave your machine.** DepCart only reads the names and a few config files at the top of your workspace folder to detect languages and tools.
- Requests identify themselves as `depcart-vscode (+https://github.com/Djain912/depcart)`, as the registries' usage policies ask.

## Settings

| Setting | Default | Description |
|---|---|---|
| `depcart.aiFallback` | `true` | Ask VS Code's language model for package names when registry search finds nothing. Suggestions are only shown if they exist on the registry, and are marked **AI**. |
| `depcart.watch.checkIntervalHours` | `6` | How often DepCart checks the packages you watch for new versions, in hours (1 to 168). |

## Requirements

- VS Code 1.90 or newer.
- Works in Restricted Mode too: you can search, check package health and release notes, watch packages, and copy commands. **Run in terminal** needs a trusted folder, because installing can run the project's own scripts and config.
- The package manager you choose must be installed for "Run in terminal" to work (for example `pnpm` or `uv`).
- AI suggestions need a language model extension, such as GitHub Copilot Chat, signed in.

## Guides

- [Search and install packages from VS Code](https://djain912.github.io/depcart/guides/vscode-package-manager/): commands for npm, Python, NuGet, Rust and more, and which tool your lockfile means
- [How to check if a package is abandoned](https://djain912.github.io/depcart/guides/abandoned-packages/)
- [How to see breaking changes before you upgrade a package](https://djain912.github.io/depcart/guides/breaking-changes/)
- [How to get notified when a package has a new version](https://djain912.github.io/depcart/guides/package-update-notifications/): DepCart, Dependabot, GitHub release notifications and feeds compared

## Known limitations

- Public registries only. Private registries, `.npmrc` / pip index URLs, proxies and Artifactory aren't supported yet.
- Tool detection and "Run in terminal" use the workspace folder's root, not subfolders of a monorepo.
- No dev-dependency option yet (`-D`, `--group dev`).
- Maven, Gradle and Mix have no "add dependency" command, so those languages get a snippet to paste into your build file.
- `cargo add serde@1.0.200` uses Cargo's default (compatible-version) requirement, so Cargo may pick a newer 1.0.x.
- Release notes only come from repositories on GitHub, GitLab and Codeberg. Breaking changes are found when the notes mark them (a "Breaking changes" or "Major changes" heading, or lines starting with `BREAKING`, `[Breaking]` or `feat!:`). Some projects keep a major's notes only on their website (zod 4's are a migration guide on zod.dev); DepCart then shows the closest notes it has, such as the major's beta, and links to the releases page. Versions based on dates (`2025.8.3`) have no "major", so only their release notes are shown.
- Watching follows each package's latest release. A fix released for an older major version (say 14.2.36 while 16.x is the latest) doesn't show as new. Up to 100 packages can be watched.

Ideas and bug reports are welcome in [Issues](https://github.com/Djain912/depcart/issues).

## Development

```bash
npm install
npm test            # unit tests
npm run test:host   # runs the extension inside a real VS Code against the live registries
npm run package     # builds the .vsix
```

Press **F5** in VS Code to launch an Extension Development Host with DepCart loaded.

## Feedback and contributing

DepCart is open source and shaped by the people who use it.

- **Report a bug or suggest a feature:** use the **Feedback** link at the bottom of the DepCart sidebar, the feedback button in its title bar, or [open an issue](https://github.com/Djain912/depcart/issues/new/choose).
- **Ask for another registry or install tool** (CocoaPods, Conan, rye, vlt, ...): [request it here](https://github.com/Djain912/depcart/issues/new?template=registry_request.yml).
- **Contribute code:** read [CONTRIBUTING.md](CONTRIBUTING.md) for setup, where things live, and how to add a registry. [Good first issues](https://github.com/Djain912/depcart/labels/good%20first%20issue) are a good place to start.
- **Enjoying it?** Star the repo or [rate DepCart on the Marketplace](https://marketplace.visualstudio.com/items?itemName=djain912.depcart&ssr=false#review-details). It helps other developers find it.

## Developer

DepCart is built by **Djain912**: [LinkedIn](https://linkedin.com/in/darshanjain912) · [GitHub](https://github.com/Djain912). You'll also find a small "Developed by" link at the bottom of the DepCart sidebar.

## Credits

- Registry logos from [Simple Icons](https://simpleicons.org) (CC0). Names and logos belong to their owners and are used only to identify each ecosystem.
- Backup search, package health and release notes by [ecosyste.ms](https://ecosyste.ms).

## License

[MIT](LICENSE)
