/** The parts of lowlight's result (a hast tree) that wardby reads. */
export interface HighlightNode {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HighlightNode[];
}

export interface Lowlight {
  highlight(language: string, value: string): HighlightNode;
  highlightAuto(value: string): HighlightNode;
  registered(aliasOrLanguage: string): boolean;
  listLanguages(): string[];
}

/** See lowlight.mjs: highlight.js's common languages, and no guessing for an unknown one. */
export declare const lowlight: Lowlight;
