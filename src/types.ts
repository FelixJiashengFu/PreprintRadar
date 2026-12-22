export type Source =
  | "arxiv"
  | "chemrxiv"
  | "biorxiv"
  | "medrxiv"
  | "researchsquare"
  | "preprints"
  | "beilstein"
  | "ssrn"
  | "eartharxiv"
  | "essoar"
  | "authorea"
  | "engrxiv"
  | "ecsarxiv"
  | "osf"
  | "qeios"
  | "scielo"
  | "engage"
  | "socarxiv"
  | "psyarxiv"
  | "edarxiv"
  | "metaarxiv"
  | "mediarxiv"
  | "kcworks"
  | "jmir"
  | "sportrxiv"
  | "ecoevorxiv"
  | "agrirxiv"
  | "paleorxiv"
  | "techrxiv"
  | "optica"
  | "advance"
  | "verixiv";

/** Sources read from DataCite instead of Crossref (src/sources/repository.ts). */
export type RepoSource = "kcworks";

export interface AlternateSource {
  source: Source;
  uid: string;
  extId: string;
  url: string;
  pdfUrl: string;
  doi?: string;
}

export interface PaperEnrichment {
  fetchedAt: string;
  citedByCount: number | null;
  referencedWorksCount: number | null;
  publishedIn?: {
    journal: string;
    doi?: string;
    url?: string;
    year?: number;
  };
  oaPdfUrl?: string;
  institutions: string[];
  concepts: string[];
  openAlexUrl?: string;
}

export interface AiSummary {
  createdAt: string;
  model: string;
  zhTitle: string;
  tldr: string;
  highlights: string[];
  limitations: string;
  suggestedTags: string[];
}

export type ReadStatus = "" | "reading" | "done";

export interface Paper {
  /** "arxiv:2610.28529" or "chemrxiv:15010774" — version-independent */
  uid: string;
  source: Source;
  extId: string;
  version: number;
  title: string;
  authors: string[];
  abstract: string;
  /** ISO time. arXiv: first version; ChemRxiv: when this version was posted */
  published: string;
  /** ISO time of the version we hold */
  updated: string;
  categories: string[];
  doi?: string;
  url: string;
  pdfUrl: string;
  comment?: string;
  journalRef?: string;
  license?: string;
  /** Same work also discovered on other preprint servers during cross-source folding. */
  alsoOn?: AlternateSource[];
}

export interface Topic {
  id: number;
  name: string;
  query: string;
  sources: Source[];
  arxivCats: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ExportMode = "merged" | "separate" | "digest";
/** Everything that lands in the export folder and shows up in 导出记录 — the three PDF modes plus the daily brief. */
export type ExportKind = ExportMode | "brief";
