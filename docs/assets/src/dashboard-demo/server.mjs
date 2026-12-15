import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };
const port = Number(process.env.DEMO_PORT || 4317);

createServer(async (request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname.replace(/^\/$/, '/index.html');
  if (!/^\/[a-z-]+\.(html|js)$/.test(name)) return response.writeHead(404).end();
  try {
    const body = await readFile(new URL(`./app${name}`, import.meta.url));
    response.writeHead(200, { 'content-type': TYPES[name.slice(name.lastIndexOf('.'))] }).end(body);
  } catch {
    response.writeHead(404).end();
  }
}).listen(port, '127.0.0.1');
