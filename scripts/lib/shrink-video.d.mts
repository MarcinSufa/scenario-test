export function shrinkVideo(
  file: string,
  options?: { ffmpeg?: string },
): { shrunk: true; before: number; after: number } | { shrunk: false; before: number; reason: string };
