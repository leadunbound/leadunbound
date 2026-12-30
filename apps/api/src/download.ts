import type { Response } from 'express';

/** A file that holds only the newest rows says so in its name (R-50). */
export interface Export { csv: string; cutAt: number | null }

export function download(response: Response, name: string, { csv, cutAt }: Export): string {
  response.setHeader('content-disposition', `attachment; filename="${name}${cutAt === null ? '' : `-newest-${cutAt}-only`}.csv"`);
  return csv;
}
