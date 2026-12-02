export interface GifSearchResult {
  url: string;
  title: string;
  width?: number;
  height?: number;
}

export interface ConvertVideoOptions {
  reverse?: boolean;
  speed?: number; // 2 = 2x, 0.5 = 0.5x
  maxDurationSeconds?: number;
  signal?: AbortSignal;
}
