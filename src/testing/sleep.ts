// A wait that uses no Bun API, for the page helpers that also run in `extkitjs/safari` (which is built for Node as well as for Bun).
export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
