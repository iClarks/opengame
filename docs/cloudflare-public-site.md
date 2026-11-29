# Cloudflare public play site

This deployment publishes a browser catalog of OpenGame templates and a browser remix editor. It is the public site for a custom domain such as `game.loohcs.com`. It is not the local Studio.

The Worker name is `opengame`. Configuration lives in `workers/public-site/wrangler.jsonc`. The build writes `dist/cloudflare/`, which is gitignored. Catalog zip files are not uploaded with the Worker.

## What visitors can do

- Browse every template card, cover, title, and description from `templates/games`.
- Play the games whose `index.html` is already in this checkout. Those files are copied into the deployment.
- Play a catalog-only game by downloading its published zip from `https://releases.open-design.ai/open-game/games/objects/<sha256>.zip`. The Worker proxies that object only when the hash is in `templates/game-downloads.json`. The browser checks the size and SHA-256, unpacks the zip, and plays it from a same-origin cache.
- Start **开发** from a gallery card or a play page. That copies the template into a draft, opens a file tree and code editor, previews the draft, and downloads a zip.

Included games are served from `/games/<id>/`. Catalog downloads use `/catalog-bundles/<sha256>.zip` and then `/bundle/<id>/…` inside the browser. The gallery is `/`. A player shell is `/play/<id>`. The remix studio is `/remix/<id>`.

## Develop in the browser

**开发** copies the template. It does not edit the shared files under `/games/<id>/`. The draft lives in this browser's IndexedDB database `opengame-remix`. Reloading `/remix/<id>?draft=<id>` opens the same draft. There is no account and no cloud copy. Clearing site data for the hostname deletes the drafts.

The studio page is in Chinese. It has a file tree, a text editor, and a preview. Text files (HTML, CSS, JavaScript, JSON, SVG, Markdown) can be edited. Binary files stay in the draft and are included in the preview and the zip. **下载** saves `<template-id>-remix.zip`. **再复制一份** starts another draft and leaves the current one in place.

The preview iframe is sandboxed as `allow-scripts allow-pointer-lock`. It does not set `allow-same-origin`, so game code cannot read the parent page, its cookies, or its storage. The preview document also sends a Content Security Policy that allows only inline code and `data:` / `blob:` assets. Relative image and file paths in the draft are rewritten to those data URLs. The play page is different on purpose: `/play/<id>` still uses a same-origin iframe so an unmodified template can load its own files.

## Model assistant

The remix page has a chat assistant. It can list, read, and write text files in the current draft. After a write, the same sandboxed preview refreshes. It does not run Puppeteer, sync the draft, or sign the visitor in.

The visitor brings a model API key. Saved profiles live in this browser's IndexedDB database `opengame-models` (separate from the `opengame-remix` drafts). Each profile has a display name, a provider, a model id, and a key. Custom profiles also have an HTTPS base URL. The page can store more than one profile and the visitor picks the active one. A saved key is shown only as a mask. Chat text stays in the open page. Clearing site data for the hostname deletes the profiles and the drafts.

Presets are OpenAI, Anthropic, Gemini, OpenRouter, and DeepSeek. **自定义接口** is any OpenAI-compatible HTTPS base URL, so a gateway such as SiliconFlow can be used. The browser sends the key only to `POST /api/model` on this same Worker. It does not call the provider host itself.

The Worker does not store the key, does not write it to a binding, and does not put `Authorization`, `x-api-key`, or the request body in its logs. A log line may include the provider id and the upstream status. The browser sends the key in the `x-api-key` header. Do not enable request-header logging, and redact that header if a log drain records headers. The proxy has no KV, R2, or D1 binding, and deploy does not need an extra secret.

Allowlisted official hosts:

| Provider | Host | Request |
| --- | --- | --- |
| OpenAI | `api.openai.com` | `POST /v1/chat/completions` |
| Anthropic | `api.anthropic.com` | `POST /v1/messages` |
| Gemini | `generativelanguage.googleapis.com` | `POST /v1beta/models/<model>:streamGenerateContent` |
| OpenRouter | `openrouter.ai` | `POST /api/v1/chat/completions` |
| DeepSeek | `api.deepseek.com` | `POST /chat/completions` |

A custom base URL is accepted only when all of these are true:

- The scheme is `https`, with port 443 or the default port, and no username, password, query, or fragment.
- The host is a public DNS name. IP addresses, `localhost`, `.local`, `.internal`, and metadata names are rejected.
- DNS answers are checked before the request. The name is rejected when it does not resolve, or when any address is private, loopback, link-local, documentation, or a metadata address. A name could still change between that check and the fetch; Workers also refuse private-address fetches.
- The Worker calls only `{base}/chat/completions`. It does not forward an arbitrary path or method.
- Redirects are refused. The visitor's other headers, including cookies, are not forwarded.

That last path is still a relay to one public chat endpoint the visitor chose. It is not a general HTTP proxy. Official presets ignore any base URL the browser sends and use the host in the table.

Responses are streamed back when the provider sends an event stream. The key is attached upstream as `Authorization: Bearer`, Anthropic's `x-api-key`, or Gemini's `x-goog-api-key`. It is not written into the JSON body.

Every included game (the ones copied into `/games/<id>/`) can be remixed from that file list. Catalog games use the same unzip path as Play: the studio downloads the published zip, checks it, and stores the unpacked files as a draft. A draft whose mapped assets are larger than 48 MiB can still be edited and downloaded, but the preview tells you it does not fit. Very large bundles can also fail to fit in browser storage. The four bundles larger than 25 MiB are the ones most likely to hit that limit.

Drafts are not projects in the local Studio. The chat assistant edits the draft in the browser with the visitor's own model key. It is not the local agent, and it does not add capture, trailers, media generation, or publishing.

## What still needs OpenGame on a computer

The Node server, Studio UI, stdio MCP, local agents, the cloud bridge, Puppeteer or Chrome capture, trailers, FFmpeg, media generation, multiplayer rooms, and platform publishing (WeChat, TikTok, Douyin) do not run on this Worker. The remix assistant is a browser tool loop against the visitor's model API. It is not those local agents. Those features need the [local setup](opengame-setup.md) or the [Docker deployment](../deploy/README.md). A published play link is a snapshot of a template. A remix draft stays in the browser that created it.

Playable templates run in a same-origin iframe so their relative files and the catalog cache can load. Remix previews do not. See [Develop in the browser](#develop-in-the-browser).

## Why Workers static assets

The connected account's Pages API is not usable here. The site is a Worker plus [static assets](https://developers.cloudflare.com/workers/static-assets/). `wrangler deploy` publishes it. No Pages project is required.

Workers limits that this build stays inside, for both Free and Paid plans:

| Limit | This site |
| --- | --- |
| 20,000 files on the Free plan (100,000 on Paid), 25 MiB per file | Covers, design-system files, and the in-repo games. One in-repo file is well under 1 MiB. The build fails if a copied file is larger than 25 MiB or is still a Git LFS pointer. |
| Worker memory 128 MB | The Worker streams a catalog zip. It does not unzip it. The browser unpacks the download. |
| No total asset-byte cap beyond the file count and per-file size | The in-repo playable set is a few megabytes plus about 24 MB of covers. The 250 hosted zips, about 2 GB compressed, stay on the existing public catalog. |

Four published bundles are larger than 25 MiB. They are not Worker assets. The largest is about 73 MiB and is streamed through the proxy. A very large bundle can still fail in a memory-constrained browser; the player shows the error and can retry.

The build does not download Git LFS media. `.lfsconfig` excludes LFS by default, and many included games keep small WebP artwork as pointers until it is fetched. A pointer is not copied into the site. The game still ships, and its canvas fallback remains playable. `index.html` itself must be real source; a pointer there stops the build.

Fetch artwork before building when you want the original images:

```sh
git lfs pull --include="templates/games/**" --exclude=""
npm run build:public-site
```

The build summary includes `skippedLfs` when any artwork pointer was left out. That pull is about 2 MB for the current templates, not the rest of the repository.

## Build

From the repository root, with Node.js 22.18 or newer. No extra npm install is required for this build.

```sh
npm run build:public-site
```

The command writes `dist/cloudflare/` and prints counts for included games and catalog downloads.

Check the packaging without publishing:

```sh
node --experimental-strip-types --test workers/public-site/public-site.test.mjs workers/public-site/remix.test.mjs workers/public-site/model-proxy.test.mjs workers/public-site/agent.test.mjs
```

Preview on this machine:

```sh
npm run build:public-site
npx wrangler@4.169.1 dev --config workers/public-site/wrangler.jsonc
```

Open the printed local URL. `http://127.0.0.1` is a secure context, so catalog games can install their player cache.

## Deploy

Authenticate Wrangler to the Cloudflare account that should own the Worker. Do not put an API token in the repository. `wrangler login` or a `CLOUDFLARE_API_TOKEN` in the shell environment are both fine. The deploy token needs Workers Scripts edit access. It does not need Pages access.

The config does not set `account_id`, a route, or a custom domain. Deploy creates or updates the `opengame` Worker and its `*.workers.dev` hostname. It does not change DNS.

```sh
npm run build:public-site
npx wrangler@4.169.1 deploy --config workers/public-site/wrangler.jsonc
```

`npx wrangler@4.169.1 deploy --dry-run --config workers/public-site/wrangler.jsonc` packages the Worker and reads the asset directory. It does not upload the script or change DNS. A dry run does not prove the live hostname.

Logs and traces are enabled on the Worker. Static files are served by the asset layer and do not each produce a Worker log. Catalog proxy failures log a JSON message with the bundle hash and status. The model proxy logs only a short message, the provider id, and the upstream status. It does not log keys or request bodies. Leave request-header logging off.

## Attach game.loohcs.com

Do this only after a deploy you want to publish, and only from the account that already hosts the active `loohcs.com` zone. There is no `game` DNS record yet. Do not create an A or CNAME record first; the custom-domain step creates the proxied record. A conflicting record should be removed before binding.

The zone and the Worker must be on the same Cloudflare account.

Dashboard: Workers & Pages → `opengame` → Settings → Domains & Routes → Add → Custom domain → `game.loohcs.com`.

Or, with a token that can also edit DNS for `loohcs.com`:

```sh
npx wrangler@4.169.1 domains add game.loohcs.com --config workers/public-site/wrangler.jsonc
```

That command binds the hostname. It is separate from `wrangler deploy` and is the step that changes DNS. The `*.workers.dev` URL keeps working.

If the script name `opengame` is already used in the account, rename `name` in `workers/public-site/wrangler.jsonc` before the first deploy and use that name in the domain step. The public URLs do not contain the script name once the custom domain is attached.

## Routes

| URL | Serves |
| --- | --- |
| `/` | Gallery |
| `/play/<id>` | Player shell |
| `/remix/<id>` | Browser remix studio. `?draft=<id>` selects a saved draft |
| `POST /api/model` | Forwards one chat request to an allowlisted model host. The key is not stored |
| `/games/<id>/` | An included game |
| `/covers/<id>.webp` | Cover for a catalog-only game |
| `/catalog.json` | Gallery data generated by the build. Included games list their copied files |
| `/catalog-bundles/<sha256>.zip` | Proxied public catalog object |
| anything else | `404.html` |

HTML trailing slashes are handled by the asset layer (`html_handling = auto-trailing-slash`). Unknown paths reach the Worker, which returns the 404 page.
