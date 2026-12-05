# Counter

A small Bun app. Open the page and click **Add one**. The count lives in memory
and resets when the app restarts. No dependencies or build step.

## Run

From this directory:

```sh
bun server.ts
```

Open `http://127.0.0.1:3000/`. Set `PORT` to use another port.

## Check

```sh
curl -fsS http://127.0.0.1:3000/
curl -fsS http://127.0.0.1:3000/health
curl -i -d '' http://127.0.0.1:3000/increment
curl -fsS http://127.0.0.1:3000/
```

The health route returns `{"ok":true}`. Increment returns a redirect to the page;
the next page request shows the updated count.
