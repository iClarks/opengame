# Cloudflare public play site

This deployment publishes a browser catalog of OpenGame templates and a browser remix editor. It is the public site for a custom domain such as `game.loohcs.com`. It is not the local Studio.

The Worker name is `opengame`. Configuration lives in `workers/public-site/wrangler.jsonc`. The build writes `dist/cloudflare/`, which is gitignored. Catalog zip files are not uploaded with the Worker.

## What visitors can do

- Browse every template card, cover, title, and description from `templates/games`.
- Play the games whose `index.html` is already in this checkout. Those files are copied into the deployment.
- Play a catalog-only game by downloading its published zip from `https://releases.open-design.ai/open-game/games/objects/<sha256>.zip`. The Worker proxies that object only when the hash is in `templates/game-downloads.json`. The browser checks the size and SHA-256, unpacks the zip, and plays it from a same-origin cache.
- Start **开发** from a gallery card or a play page. That copies the template into a draft, opens a file tree and code editor, previews the draft, and downloads a zip.
- Forward the gallery, a game card, a play page, or a remix page. A published remix gets its own public play link.

Included games are served from `/games/<id>/`. Catalog downloads use `/catalog-bundles/<sha256>.zip` and then `/bundle/<id>/…` inside the browser. The gallery is `/`. A player shell is `/play/<id>`. The remix studio is `/remix/<id>`. A published remix snapshot is `/s/<id>`.

## Develop in the browser

**开发** copies the template. It does not edit the shared files under `/games/<id>/`. The draft lives in this browser's IndexedDB database `opengame-remix`. Reloading `/remix/<id>?draft=<id>` opens the same draft. There is no account and no cloud copy. Clearing site data for the hostname deletes the drafts.

The studio page is in Chinese. It has a file tree, a text editor, and a preview. Text files (HTML, CSS, JavaScript, JSON, SVG, Markdown) can be edited. Binary files stay in the draft and are included in the preview and the zip. **下载** saves `<template-id>-remix.zip`. **再复制一份** starts another draft and leaves the current one in place.

The preview iframe is sandboxed as `allow-scripts allow-pointer-lock`. It does not set `allow-same-origin`, so game code cannot read the parent page, its cookies, or its storage. The preview document also sends a Content Security Policy that allows only inline code and `data:` / `blob:` assets. Relative image and file paths in the draft are rewritten to those data URLs. The play page is different on purpose: `/play/<id>` still uses a same-origin iframe so an unmodified template can load its own files.

## Model assistant

The remix page has a chat assistant. It can list, read, and write text files in the current draft. After a write, the same sandboxed preview refreshes. It does not run Puppeteer, sync the draft, or sign the visitor in.

The visitor brings a model API key. Saved profiles live in this browser's IndexedDB database `opengame-models` (separate from the `opengame-remix` drafts). Each profile has a display name, a provider, a model id, and a key. Custom profiles also have an HTTPS base URL. The page can store more than one profile and the visitor picks the active one. A saved key is shown only as a mask. Chat text stays in the open page. Clearing site data for the hostname deletes the profiles and the drafts.

Presets are OpenAI, Anthropic, Gemini, OpenRouter, and DeepSeek. **自定义接口** is any OpenAI-compatible HTTPS base URL, so a gateway such as SiliconFlow can be used. The browser sends the key only to `POST /api/model` on this same Worker. It does not call the provider host itself.

The Worker does not store the key, does not write it to a binding, and does not put `Authorization`, `x-api-key`, or the request body in its logs. A log line may include the provider id and the upstream status. The browser sends the key in the `x-api-key` header. Do not enable request-header logging, and redact that header if a log drain records headers. The model proxy does not read or write the share KV or R2 bindings below, and it does not need an extra secret.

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

## Forward a page

**分享** is on the gallery header, each game card, the play bar, the remix studio, and a published snapshot. The sheet is in Chinese and leads with a vertical poster, 1080×1440 (3:4). The picture has the cover when it loads, the title, a short description, a QR code of the public URL, the lines 扫码玩游戏 and 也可以动手复刻，做一款自己的游戏, and the words OpenGame plus the page’s host (on the live site, `game.loohcs.com`). If the QR cannot be drawn, the first of those lines is 打开链接玩游戏 and the second line still appears. If the cover is missing or the browser cannot draw it, the poster still finishes with large type and the same QR code. A title or description that looks like a model key is left off the picture.

The poster image is also uploaded to this site as `https://<host>/posters/<id>.png` when the share storage bindings exist, so the preview is a normal image address. **保存海报** does not write the Photos library by itself.

- In WeChat, the button asks the visitor to long-press that image and choose **保存图片**, which puts it in the phone album (相册). The same menu can send it to a friend, a group, or Moments.
- On iPhone Safari, the button opens the system share sheet and tells the visitor to choose **存储图像**. That is the step that saves into the album. Choosing another app does not.
- On other browsers, the button downloads a file. The sheet says the file is in Downloads or Files, and that it is not in the album yet. Long-press **保存图片** is the album path when the hosted image loaded.

**分享海报**, **复制链接**, and the 微博, QQ, X, Facebook, WhatsApp, Telegram, and email actions stay available. The sheet never says the poster is already in the album after a file download.

In the WeChat in-app browser the page does not pretend it can open the friend picker or Moments. There is no WeChat official-account JS-SDK and no `wx-open-launch` button: this repo has no app id or ticket server. A poster image is public to anyone with its URL. It is the picture only, and it uses the same KV and R2 bindings as remix snapshots. If those bindings are missing, the preview falls back to a data URL and the album hint says long-press may not offer **保存图片**.

Sharing a template uses its public `/play/<id>` URL from a card or the play page. The remix page can forward that same play URL. A local draft has no public URL until it is published.

Pasted links need a card without running JavaScript. The Worker injects Open Graph and Twitter title, description, url, and image for `/`, `/play/<id>`, `/remix/<id>`, and `/s/<id>`. The image is the catalog cover when the game has one, or the snapshot cover when the visitor published an image. WeChat’s crawler often does not show a WebP cover; PNG and JPEG covers are more reliable. WeChat also caches the card, so a later title change on the same URL may not appear immediately. This is not WeChat mini-game, TikTok, or Douyin publishing.

## Publish a remix snapshot

**发布当前草稿** on the remix page uploads the current IndexedDB draft and returns `/s/<id>`. The id is random. Anyone with the link can play. The sheet says that. Clearing site data in the authoring browser does not delete the public snapshot. There is no account and no visitor delete. An operator can remove one work by deleting the KV key `share:<id>` and the R2 prefix `shares/<id>/`.

The upload is the draft files only. The page does not read the `opengame-models` database. The Worker rejects the whole request when it sees a credential-shaped file name (such as `.env`, a private key, or `credentials.json`), a private key, a common model-key prefix, or an extra JSON field such as `apiKey` or `profiles`. A rejected body is not stored. The API also rejects path traversal, file types outside the game allowlist, more than 400 files, and more than 8 MiB of decoded bytes (the JSON body itself is limited to 12 MiB). Publishing is limited to 30 requests an hour for each client address. `GET /s/<id>/files/…` reads only a path named in that snapshot’s manifest. It does not fetch an arbitrary URL.

The playable page loads those files into the same sandboxed preview used by the studio: `allow-scripts allow-pointer-lock`, without `allow-same-origin`. A direct request for a published HTML file also sends `Content-Security-Policy: default-src 'none'; sandbox`, so opening that file URL does not run it as a page of this site.

### Storage the operator creates before deploy

Catalog forwarding does not need storage. Publishing and playing `/s/<id>` do. `wrangler.jsonc` already names the bindings. The KV id is a placeholder of zeros until you replace it. `wrangler dev` can simulate the bindings locally. A production deploy fails until the namespace and bucket exist and the id is the real one.

From the repository root, in the Cloudflare account that should own the Worker:

```sh
npx wrangler@4.169.1 kv namespace create SHARES --config workers/public-site/wrangler.jsonc
npx wrangler@4.169.1 r2 bucket create opengame-shares --config workers/public-site/wrangler.jsonc
```

Copy the printed namespace id into `kv_namespaces[].id` for the `SHARES` binding in `workers/public-site/wrangler.jsonc`. The R2 binding name is `SHARE_BUCKET` and the bucket name is `opengame-shares`. If that bucket name is already taken in the account, create a different bucket and put that name in `bucket_name`. Do not put an API token, a model key, or the namespace id’s secret material anywhere else; the namespace id is an identifier, not a credential, and it is account-specific.

If the bindings are missing at runtime, `POST /api/shares` returns HTTP 503 and `{"error":"storage-unconfigured"}` with the same instruction. `GET /s/<id>` returns a short page that says the storage is not connected. Neither path stores the body.

Every included game (the ones copied into `/games/<id>/`) can be remixed from that file list. Catalog games use the same unzip path as Play: the studio downloads the published zip, checks it, and stores the unpacked files as a draft. A draft whose mapped assets are larger than 48 MiB can still be edited and downloaded, but the preview tells you it does not fit. Very large bundles can also fail to fit in browser storage. The four bundles larger than 25 MiB are the ones most likely to hit that limit.

Drafts are not projects in the local Studio. The chat assistant edits the draft in the browser with the visitor's own model key. It is not the local agent, and it does not add capture, trailers, or media generation. Publishing a snapshot, above, only stores the draft files the visitor chose to forward.

## What still needs OpenGame on a computer

The Node server, Studio UI, stdio MCP, local agents, the cloud bridge, Puppeteer or Chrome capture, trailers, FFmpeg, media generation, multiplayer rooms, and platform publishing (WeChat mini game, TikTok, Douyin) do not run on this Worker. The remix assistant is a browser tool loop against the visitor's model API. It is not those local agents. Forwarding a link, above, is not that platform publishing. Those features need the [local setup](opengame-setup.md) or the [Docker deployment](../deploy/README.md). A template play link is a page for that template. A remix draft stays in the browser that created it until the visitor publishes a snapshot at `/s/<id>`.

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
node --experimental-strip-types --test workers/public-site/public-site.test.mjs workers/public-site/remix.test.mjs workers/public-site/model-proxy.test.mjs workers/public-site/agent.test.mjs workers/public-site/share.test.mjs workers/public-site/poster.test.mjs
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

`npx wrangler@4.169.1 deploy --dry-run --config workers/public-site/wrangler.jsonc` packages the Worker and reads the asset directory. It does not upload the script or change DNS. A dry run does not prove the live hostname. Replace the `SHARES` namespace id and create the R2 bucket first, or the dry run stops on the placeholder binding. That is described under [Publish a remix snapshot](#publish-a-remix-snapshot).

Logs and traces are enabled on the Worker. Static files are served by the asset layer and do not each produce a Worker log. Catalog proxy failures log a JSON message with the bundle hash and status. The model proxy logs only a short message, the provider id, and the upstream status. It does not log keys or request bodies. Share publish failures log only that the publish failed. They do not log the body, file names, or keys. Leave request-header logging off.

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
| `/` | Gallery, with Open Graph tags for this origin |
| `/play/<id>` | Player shell, with that game’s title, description, and cover |
| `/remix/<id>` | Browser remix studio. `?draft=<id>` selects a saved draft. The card describes that template |
| `/s/<id>` | A published remix snapshot. Anyone with the link can play |
| `/s/<id>/cover` | Cover image for that snapshot, when it has one |
| `/s/<id>/files/<path>` | One file from that snapshot. Not an open proxy |
| `POST /api/posters` | Stores one poster PNG and returns its public image URL. Fails with 503 when `SHARES` or `SHARE_BUCKET` is missing |
| `/posters/<id>.png` | That poster image, so a phone can long-press it into the album |
| `POST /api/shares` | Publishes one remix snapshot. Fails with 503 when `SHARES` or `SHARE_BUCKET` is missing |
| `GET /api/shares/<id>` | Title, file list, and public URL for one snapshot. No model keys |
| `POST /api/model` | Forwards one chat request to an allowlisted model host. The key is not stored |
| `/games/<id>/` | An included game |
| `/covers/<id>.webp` | Cover for a catalog-only game |
| `/catalog.json` | Gallery data generated by the build. Included games list their copied files |
| `/catalog-bundles/<sha256>.zip` | Proxied public catalog object |
| anything else | `404.html` |

HTML trailing slashes are handled by the asset layer (`html_handling = auto-trailing-slash`). Unknown paths reach the Worker, which returns the 404 page.
