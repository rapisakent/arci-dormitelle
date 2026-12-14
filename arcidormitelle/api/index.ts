import type { IncomingMessage, ServerResponse } from 'http';
import app from '../server';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  const rawUrl = req.url || '/';
  try {
    const parsed = new URL(rawUrl, 'http://localhost');
    const originalPath = parsed.searchParams.get('__route_path');
    if (originalPath && originalPath.startsWith('/')) {
      parsed.searchParams.delete('__route_path');
      const remainingQuery = parsed.searchParams.toString();
      req.url = remainingQuery ? `${originalPath}?${remainingQuery}` : originalPath;
    }
  } catch {
    // Keep req.url unchanged if URL parsing fails
  }

  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
