import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
const mime = {'.js':'text/javascript', '.json':'application/json', '.css':'text/css', '.html':'text/html', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.txt':'text/plain'};
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  try {
    if (!/^[a-z0-9_-]+\.[a-z0-9]+$/i.test(file) || !mime[extname(file)]) throw new Error();
    const data = await readFile(new URL('./web/' + file, import.meta.url));
    res.writeHead(200, {'Content-Type': mime[extname(file)], 'Cache-Control': 'no-store'}).end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
});
server.listen(Number(process.env.PORT || 4173), '127.0.0.1', () => console.log('Capflare  http://127.0.0.1:' + server.address().port));
