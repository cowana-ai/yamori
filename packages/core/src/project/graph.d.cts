// Declarations for graph.cjs, generated once from the JavaScript with tsc and kept by
// hand until the file is converted to TypeScript (core spec C12).
declare const _exports: {
    scanSelection: typeof scanSelection;
    MAX_CODE_FILES: number;
    stampSections: typeof stampSections;
    gapCode: typeof gapCode;
    blockFreshness: typeof blockFreshness;
    shiftLineMap: typeof shiftLineMap;
    scriptBlocks: typeof scriptBlocks;
    prioritizeFiles: typeof prioritizeFiles;
    includeSourceFiles: typeof includeSourceFiles;
    gitInfo: typeof gitInfo;
    sourceView: typeof sourceView;
    sourceLimit: typeof sourceLimit;
    projectNames: typeof projectNames;
    tokensOf: typeof tokensOf;
    formatTokens: typeof formatTokens;
    blockText: typeof blockText;
    outlineText: typeof outlineText;
    definitionOutline: typeof definitionOutline;
    blocksAt: typeof blocksAt;
    withLock: typeof withLock;
    updateStoreFile: typeof updateStoreFile;
    storeDirFor: typeof storeDirFor;
    recordStore: typeof recordStore;
    locateProject: typeof locateProject;
    listSourceFiles: typeof listSourceFiles;
    readInside: typeof readInside;
    scanFolder: typeof scanFolder;
    searchProject: typeof searchProject;
    pseudocodeText: typeof pseudocodeText;
    syncMirror: typeof syncMirror;
    MIRROR: string;
    planParts: typeof planParts;
    GRAPH_VERSION: number;
    testsFor: typeof testsFor;
    VALUE_KINDS: {
        image: string[];
        document: string[];
        data: string[];
        audio: string[];
        video: string[];
        archive: string[];
        file: string[];
        bytes: string[];
        stream: string[];
        pil: string[];
        array: string[];
        table: string[];
    };
    valueKind: typeof valueKind;
    blockAt: typeof blockAt;
    symbolLinks: typeof symbolLinks;
    tourStep: typeof tourStep;
    folderTree: typeof folderTree;
    readingPathFor: typeof readingPathFor;
    layoutGrouped: typeof layoutGrouped;
    defaultCollapsed: typeof defaultCollapsed;
    folderOf: typeof folderOf;
    GRAMMARS: string[];
    GRAMMAR_FOR: {
        '.py': string;
        '.js': string;
        '.jsx': string;
        '.mjs': string;
        '.cjs': string;
        '.ts': string;
        '.tsx': string;
        '.mts': string;
        '.cts': string;
        '.go': string;
        '.java': string;
        '.rs': string;
    };
    QUERIES: {
        python: string[];
        javascript: string[];
        go: string[];
        java: string[];
        rust: string[];
    };
    MAX_FILES: number;
    MAX_FILE_BYTES: number;
    Indexer: typeof Indexer;
    regexExtract: typeof regexExtract;
    resolveImport: typeof resolveImport;
    resolutionContext: typeof resolutionContext;
    buildGraph: typeof buildGraph;
    pageRank: typeof pageRank;
    readingPath: typeof readingPath;
    graphView: typeof graphView;
    layoutView: typeof layoutView;
    folderDepth: typeof folderDepth;
    skeleton: typeof skeleton;
    noteBatches: typeof noteBatches;
    linksFor: typeof linksFor;
    glossaryOf: typeof glossaryOf;
    termPattern: typeof termPattern;
    projectContextFor: typeof projectContextFor;
    scanFiles: typeof scanFiles;
    ProjectStore: typeof ProjectStore;
    isTest: typeof isTest;
};
export = _exports;
declare const prioritizeFiles: (rels: any) => any[];
declare const isTest: (rel: any) => boolean;
declare class Indexer {
    dir: string;
    runtime: any;
    languages: Map<any, any>;
    constructor(grammarDir?: string);
    init(): any;
    language(grammar: any): any;
    pythonBindings(text: any): Promise<Map<any, any>>;
    extract(rel: any, text: any): Promise<{
        defs: never[];
        refs: never[];
        imports: never[];
        tests: never[];
    } | {
        defs: any;
        refs: any[][];
        imports: any;
        main: boolean;
        blocks?: {
            name: any;
            kind: string;
            line: any;
            start: any;
            end: any;
        }[] | undefined;
    }>;
}
declare function scriptBlocks(defs: any, text: any): {
    name: any;
    kind: string;
    line: any;
    start: any;
    end: any;
}[];
declare function regexExtract(rel: any, text: any): {
    defs: any;
    refs: any[][];
    imports: any;
    main: boolean;
    blocks?: {
        name: any;
        kind: string;
        line: any;
        start: any;
        end: any;
    }[] | undefined;
};
declare function resolveImport(from: any, imp: any, ctx: any): any[];
declare function resolutionContext(rels: any, manifests?: {}): {
    files: Set<any>;
    dirs: Map<any, any>;
    goModules: {
        dir: string;
        module: string;
    }[];
    cargoRoots: string[];
    packageEntries: Set<any>;
};
declare function buildGraph(records: any, manifests?: {}): {
    version: number;
    files: {};
    edges: {
        from: any;
        to: any;
        weight: number;
        imported: any;
        line: any;
        names: any[];
    }[];
};
declare function pageRank(nodes: any, edges: any, { damping, iterations }?: {
    damping?: number | undefined;
    iterations?: number | undefined;
}): {
    [k: string]: any;
};
declare function readingPath(graph: any): ({
    id: any;
    via: undefined;
    names: never[];
} | undefined)[];
declare function folderOf(rel: any, depth: any): string;
declare function folderDepth(rels: any, limit?: number): number;
declare function graphView(graph: any, scope?: {}): {
    scope: string;
    depth: number;
    nodes: {
        id: string;
        kind: string;
        label: string;
        folder: any;
        count: any;
        entry: any;
        test: any;
        rank: any;
        step: number;
    }[];
    edges: any[];
} | {
    depth?: undefined;
    scope: string;
    nodes: {
        id: any;
        kind: string;
        label: string;
        folder: string;
        entry: any;
        test: any;
        rank: any;
        step: any;
        external: boolean;
    }[];
    edges: any;
};
declare function layoutView(view: any, saved?: {}, { gap, rowGap }?: {
    gap?: number | undefined;
    rowGap?: number | undefined;
}): {
    scope: any;
    nodes: any[];
    edges: any;
    width: number;
    height: number;
};
declare function folderTree(graph: any, { maxDepth }?: {
    maxDepth?: number | undefined;
}): {
    key: any;
    label: string;
    depth: any;
    count: any;
    entry: boolean;
}[];
declare function readingPathFor(graph: any, notes?: {}, folder?: string): ({
    id: any;
    why: any;
} | {
    id: string;
    start: boolean;
    usedOutside: number | undefined;
} | undefined)[];
declare function layoutGrouped(graph: any, { collapsed, saved, order }?: {
    collapsed?: never[] | undefined;
    saved?: {} | undefined;
}): {
    scope: string;
    depth: number;
    boxes: {
        id: any;
        folder: any;
        label: any;
        count: any;
        collapsed: any;
        x: any;
        y: any;
        w: any;
        h: any;
        entry: any;
        step?: any;
    }[];
    nodes: any[];
    edges: any[];
};
declare function defaultCollapsed(graph: any): string[];
declare function blockAt(explanations: any, rel: any, line: any, level: any): {
    index: any;
    level: any;
    title: any;
    hash: any;
} | undefined;
declare function symbolLinks(graph: any, rel: any, explanations?: {}, notes?: {}): any[];
declare function tourStep(graph: any, notes: any, rel: any, folder: any): {
    folder: string;
    steps: any[];
    index: number;
} | undefined;
declare function testsFor(graph: any, rel: any, startLine: any, endLine: any): {
    id: string;
    file: string;
    name: any;
    line: any;
    end: any;
    function: any;
    functionLine: any;
    functionEnd: any;
    language: any;
}[];
declare function valueKind(text: any): string | undefined;
declare function skeleton(text: any, record: any, limit?: number): string;
declare function noteBatches(items: any, { budget, fullLimit, perBatch }?: {
    budget?: number | undefined;
    fullLimit?: number | undefined;
    perBatch?: number | undefined;
}): {
    file: any;
    language: any;
    lines: any;
    full: boolean;
    body: any;
    hash: any;
    links: any;
}[][];
declare function linksFor(graph: any, rel: any, limit?: number): {
    uses: any;
    usedBy: any;
};
declare const termPattern: (names: any) => RegExp;
declare function glossaryOf(graph: any, notes: any): ({
    term: any;
    aliases: never[];
    meaning: string;
    file: string;
    line: any;
    kind: any;
} | {
    term: any;
    aliases: any;
    meaning: any;
    file: string;
    line: any;
    outdated: boolean;
})[];
declare function projectContextFor(graph: any, notes: any, rel: any, text: any, explanations?: {}): {
    note: string;
    project?: any;
    file: {
        path: any;
        purpose?: any;
        role?: any;
        entryPoint?: boolean | undefined;
        readingStep?: any;
    };
    uses: any;
    usedBy: any;
    glossary: ({
        term: any;
        aliases?: any;
        meaning: any;
        defined: string;
        outdated?: boolean | undefined;
    } | {
        term: any;
        aliases?: any;
        kind: any;
        defined: string;
        outdated?: boolean | undefined;
    })[];
    fingerprint: string;
} | undefined;
declare function sourceLimit(rel: any): 500000 | 10000000;
declare function sourceView(rel: any, raw: any): {
    text: any;
    notebookCells?: undefined;
    language?: undefined;
} | {
    text: string;
    notebookCells: any[];
    language: any;
};
declare function gitInfo(root: any): Promise<{
    name: string;
    detached: boolean;
    root: string;
    gitDir: string;
} | undefined>;
declare function scanSelection(rels: string[]): { files: string[]; limited: boolean };
type ScanOptions = { signal?: AbortSignal; onProgress?: (progress: { done: number; total: number }) => void; extractMany?: (items: { rel: string; text: string }[]) => Promise<unknown[] | undefined> };
declare function scanFiles(files: any, previous: any, indexer: any, options?: ScanOptions): Promise<{
    records: {};
    parsed: number;
    reused: number;
    skipped: number;
}>;
declare class ProjectStore {
    cache: any;
    dir: any;
    constructor(cache: any, root: any, dir: any);
    file(name: any): string;
    load(): Promise<{
        graph: any;
        notes: any;
        layout: any;
        explanations: any;
        plans: any;
    }>;
    save(name: any, value: any): any;
}
declare function withLock(dir: any, work: any): Promise<any>;
declare function updateStoreFile(dir: any, name: any, change: any): Promise<any>;
declare function storeDirFor(cacheRoot: any, rootPath: any, key?: any): Promise<string>;
declare function recordStore(cacheRoot: any, rootPath: any, dir: any, key?: any): Promise<void>;
declare function locateProject(cwd: any, cacheRoot: any): Promise<{
    root: string;
    dir: string;
    key: any;
    known: boolean;
} | {
    key?: undefined;
    root: string;
    dir: string;
    known: boolean;
}>;
declare function listSourceFiles(root: any): Promise<any[]>;
declare function readInside(root: any, rel: any): Promise<string>;
declare function includeSourceFiles(root: any, graph: any, paths: any, indexer: any, read?: any): Promise<any>;
declare function scanFolder(root: any, previous: any, indexer: any, key?: any, options?: ScanOptions): Promise<{
    version: number;
    files: {};
    edges: {
        from: any;
        to: any;
        weight: number;
        imported: any;
        line: any;
        names: any[];
    }[];
    scannedAt: number;
    limited: boolean;
    root: any;
}>;
declare function searchProject(graph: any, raw: any, read: any, { files: maxFiles, shown }?: {
    files?: number | undefined;
    shown?: number | undefined;
}): Promise<{
    result: {
        query: string;
        identifier: boolean;
        total: any;
        hits: any[];
        more: number;
    };
    lines: Map<any, any>;
} | undefined>;
declare function projectNames(graph: any, notes: any): Set<any>;
declare const tokensOf: (text: any) => number;
declare const formatTokens: (count: any) => string;
declare function blockText(section: any, index: any): string;
declare function outlineText(view: any): any;
declare function definitionOutline(file: any): any;
declare function blocksAt(view: any, start: any, end?: any): any;
declare function pseudocodeText(rel: any, saved: any, { hash: currentHash, sourceLines, sourceTokens }?: {}): string | undefined;
declare function syncMirror(root: any, graph: any, notes: any, explanations: any): Promise<void>;
declare function planParts(defs: any, text: any, startLine?: number, { maxParts, minLines }?: {
    maxParts?: number | undefined;
    minLines?: number | undefined;
}): any[] | undefined;
declare function stampSections<T extends { startLine: number; endLine: number }>(text: string | undefined, sections: T[]): (T & { code: string; before?: string; after: string })[];
declare function gapCode(lines: string[]): string;
declare function blockFreshness(view: any, text: string | undefined): { fresh: boolean; startLine: number; endLine: number }[];
declare function shiftLineMap(lineMap: any, delta: number): any;
