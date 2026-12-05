let count = 0;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
  fetch(request) {
    const path = new URL(request.url).pathname;

    if (request.method === "GET" && path === "/health") {
      return Response.json({ ok: true });
    }

    if (request.method === "POST" && path === "/increment") {
      count += 1;
      return new Response(null, { status: 303, headers: { location: "/" } });
    }

    if (request.method === "GET" && path === "/") {
      return new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Counter</title>
</head>
<body>
  <h1>Counter</h1>
  <p>Count: ${count}</p>
  <form method="post" action="/increment"><button>Add one</button></form>
</body>
</html>
`, { headers: { "content-type": "text/html; charset=utf-8" } });
    }

    return new Response("Not found\n", { status: 404 });
  },
});

console.log(`Counter: ${server.url}`);
