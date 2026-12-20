// Types of `snowball-stemmers` 0.6.0 (ISC; a JavaScript port of the Snowball stemmers), which ships none.
declare module 'snowball-stemmers' {
  export interface Stemmer {
    stem(word: string): string;
  }
  export function newStemmer(language: string): Stemmer;
  export function algorithms(): string[];
}
