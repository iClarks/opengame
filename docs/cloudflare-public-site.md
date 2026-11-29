# Cloudflare public play site

This deployment publishes a browser catalog of OpenGame templates. It is the public site for a custom domain such as `game.loohcs.com`. It is not the local Studio.

The Worker name is `opengame`. Configuration lives in `workers/public-site/wrangler.jsonc`. The build writes `dist/cloudflare/`, which is gitignored. Catalog zip files are not uploaded with the Worker.

## What visitors can do

- Browse every template card, cover, title, and description from `templates/games`.
- Play the games whose `index.html` is already in this checkout. Those files are copied into the deployment.
- Play a catalog-only game by downloading its published zip from `https://releases.open-design.ai/open-game/games/objects/<sha256>.zip`. The Worker proxies that object only when the hash is in `templates/game-downloads.json`. The browser checks the size and SHA-256, unpacks the zip, and plays it from a same-origin cache.

Included games are served from `/games/<id>/`. Catalog downloads use `/catalog-bundles/<sha256>.zip` and then `/bundle/<id>/…` inside the browser. The gallery is `/`. A player shell is `/play/<id>`.

## What still needs OpenGame on a computer

The Node server, Studio UI, saved projects, stdio MCP, local agents, the cloud bridge, Puppeteer or Chrome capture, trailers, FFmpeg, media generation, multiplayer rooms, and platform publishing (WeChat, TikTok, Douyin) do not run on this Worker. Those features need the [local setup](opengame-setup.md) or the [Docker deployment](../deploy/README.md). A published play link is a snapshot of a template; it does not create or save a project.

Games run in a same-origin iframe so their relative files and the catalog cache can load. This is a public catalog, not a locked third-party sandbox.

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
node --experimental-strip-types --test workers/public-site/public-site.test.mjs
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

Logs and traces are enabled on the Worker. Static files are served by the asset layer and do not each produce a Worker log. Proxy failures log a JSON message with the bundle hash and status.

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
| `/games/<id>/` | An included game |
| `/covers/<id>.webp` | Cover for a catalog-only game |
| `/catalog.json` | Gallery data generated by the build |
| `/catalog-bundles/<sha256>.zip` | Proxied public catalog object |
| anything else | `404.html` |

HTML trailing slashes are handled by the asset layer (`html_handling = auto-trailing-slash`). Unknown paths reach the Worker, which returns the 404 page.
