// Usage: node scripts/serve.mjs [port]  ->  open http://127.0.0.1:<port>/animation/
import { startServer } from './static-server.mjs';

const port = Number(process.argv[2] ?? process.env.PORT ?? 8173);
const { url } = await startServer({ port });
console.log(`OQTOPUS animation showcase: ${url}/animation/`);
console.log(`Standalone SVG:             ${url}/animation/oqtopus-animated.svg`);
