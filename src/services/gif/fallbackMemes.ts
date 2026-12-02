import type { GifSearchResult } from './types.js';

export const FALLBACK_MEME_GIFS: GifSearchResult[] = [
  {
    url: 'https://media.tenor.com/nbcGp5fYWa8AAAAM/king-theoden-angry.gif',
    title: 'King Theoden LOTR',
  },
  {
    url: 'https://media.tenor.com/65x8W7r_WvUAAAAM/popcorn-eating.gif',
    title: 'Popcorn Michael Jackson',
  },
  {
    url: 'https://media.tenor.com/aC-kL3r4y8cAAAAM/facepalm-picard.gif',
    title: 'Picard Facepalm',
  },
  {
    url: 'https://media.tenor.com/8Q0N-rZz8bIAAAAM/shocked-cat.gif',
    title: 'Shocked Cat',
  },
  {
    url: 'https://media.tenor.com/v1gZ6GfVv_QAAAAM/applause-clapping.gif',
    title: 'Citizen Kane Clapping Applause',
  },
  {
    url: 'https://media.tenor.com/W8i7s7o18p0AAAAM/leonardo-dicaprio-cheers.gif',
    title: 'Gatsby Toast Cheers',
  },
  {
    url: 'https://media.tenor.com/1GjYqgRzSg4AAAAM/confused-travolta.gif',
    title: 'Confused Travolta Pulp Fiction',
  },
  {
    url: 'https://media.tenor.com/89k6x3gD2x8AAAAM/laughing-spider-man.gif',
    title: 'J. Jonah Jameson Laughing',
  },
  {
    url: 'https://media.tenor.com/59oZkX5_m0sAAAAM/mind-blown-tim-and-eric.gif',
    title: 'Mind Blown Galaxy',
  },
  {
    url: 'https://media.tenor.com/bK5d2k_X_sYAAAAM/dancing-pedro.gif',
    title: 'Pedro Raccoon Spinning Dance',
  },
  {
    url: 'https://media.tenor.com/4C-N5w31N4UAAAAM/disaster-girl-fire.gif',
    title: 'Disaster Girl Smirk',
  },
  {
    url: 'https://media.tenor.com/O848W-Gz_ZMAAAAM/roll-safe-think-about-it.gif',
    title: 'Roll Safe Smart Head Tap',
  },
];

export function getRandomFallbackMeme(): GifSearchResult {
  const index = Math.floor(Math.random() * FALLBACK_MEME_GIFS.length);
  return FALLBACK_MEME_GIFS[index]!;
}
