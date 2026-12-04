// Declarations for cache.cjs, generated once from the JavaScript with tsc and kept by
// hand until the file is converted to TypeScript (core spec C12).
declare const _exports: {
    refreshSupport: typeof refreshSupport;
    dependencyFingerprint: typeof dependencyFingerprint;
    reconcileRefresh: typeof reconcileRefresh;
    LocalCache: typeof LocalCache;
    linePlan: typeof linePlan;
    currentSnapshot: typeof currentSnapshot;
    analyzeSource: typeof analyzeSource;
    dependencyBlocks: typeof dependencyBlocks;
    verifyBlockHashes: typeof verifyBlockHashes;
    sectionHash: typeof sectionHash;
    explainAddress: typeof explainAddress;
    gitCommit: typeof gitCommit;
    acceptsCache: typeof acceptsCache;
    isCurrent: typeof isCurrent;
    CACHE_SCHEMA_VERSION: number;
    CACHE_SCHEMA_MIN: number;
    CACHE_BYTE_LIMIT: number;
    PROMPT_FORMAT_VERSION: number;
};
export = _exports;
declare function linePlan(before: any, after: any): {
    unknown: boolean;
    changed: {
        oldStart: number;
        oldEnd: any;
        newStart: number;
        newEnd: any;
        meaningful: boolean;
    }[];
    map: (line: any) => number;
    removed: Set<any>;
};
declare function currentSnapshot(previous: any, fullText: any, stamp?: {}): any;
declare function analyzeSource(before: any, after: any, value: any, previousStale?: any[]): {
    value: any;
    staleBlocks: any[];
    removedBlocks: any[];
    shared: any;
    changedRanges: {
        oldStart: number;
        oldEnd: any;
        newStart: number;
        newEnd: any;
        meaningful: boolean;
    }[];
};
declare function dependencyBlocks(source: any, value: any, symbol: any): any;
declare function dependencyFingerprint(text: any, defs: any, name: any, kind: any): string | undefined;
declare function refreshSupport(source: any, sections: any, defs: any, budget?: number, referencesOnly?: boolean, directOnly?: boolean): string;
declare function reconcileRefresh(source: any, value: any, origins: any, indexer: any, focusChanges?: boolean): Promise<{
    value: any;
    staleBlocks: number[];
    removed: number;
    focused: Map<any, any>;
} | undefined>;
declare function gitCommit(filePath: any): Promise<{
    commit: string;
    root: string;
} | {
    commit?: undefined;
    root: string;
} | undefined>;
declare function sectionHash(source: any, section: any): string;
declare function verifyBlockHashes(analysis: any, blocks: any, nextSource: any): any;
declare function explainAddress(source: any, opts: any): string;
declare function acceptsCache(meta: any): boolean;
declare function isCurrent(meta: any): boolean;
declare class LocalCache {
    root: any;
    writes: Map<any, any>;
    versions: Map<any, any>;
    maxBytes: any;
    accounted: number;
    measured: boolean;
    evictChain: Promise<void>;
    useChain: Promise<void>;
    clock: number;
    constructor(root: any, options?: {});
    json(file: any): Promise<any>;
    write(file: any, value: any): any;
    variant(source: any, opts: any): string;
    draftScope(source: any, opts: any): string;
    sameRequest(meta: any, source: any, opts: any): boolean;
    entry(key: any, source: any): Promise<{
        value: {
            title: any;
            summary: any;
            sections: any;
        };
        meta: any;
    } | undefined>;
    origins(source: any, opts: any, value: any): Promise<Map<any, any>>;
    noteUse(token: any): Promise<void>;
    forget(tokens: any): Promise<void>;
    readable(source: any, level: any, { historical, excludeProvider }?: {
        historical?: boolean | undefined;
    }): Promise<{
        value: any;
        meta: any;
        score: number;
        currentSource: boolean;
        file: string;
    } | undefined>;
    latest(source: any, opts: any, legacy?: boolean): any;
    exact(source: any, opts: any): Promise<any>;
    moved(source: any, opts: any): Promise<any>;
    movedBlocks(source: any, opts: any, wanted: any): Promise<Map<any, any>>;
    logicStatePath(source: any): string;
    logicState(source: any): Promise<{
        reviews: any;
        activity: any;
    }>;
    saveLogicState(source: any, reviews: any, activity: any): any;
    fileGist(source: any): Promise<any>;
    saveFileGist(source: any, gist: any): any;
    fileUsage(source: any): Promise<any>;
    saveFileUsage(source: any, usage: any): any;
    reviewViews(sources: any): Promise<any>;
    save(source: any, opts: any, value: any, key: any, status?: {}, { index }?: {
        index?: boolean | undefined;
    }): Promise<{
        staleBlocks: never[];
        removedBlocks: never[];
        version: number;
        promptVersion: number;
        source: any;
        opts: {
            provider: any;
            level: any;
            model: any;
            effort: any;
            refinementSteps: any;
        };
        savedAt: number;
        contentHash: string;
        workspace: any;
        relPath: any;
        git: {
            commit: string;
            root: string;
        } | {
            commit?: undefined;
            root: string;
        } | null;
        blocks: any;
    }>;
    readFlow(key: any): Promise<any>;
    saveFlow(key: any, value: any, meta?: {}): Promise<{
        version: number;
        promptVersion: number;
        flowVersion: number;
        savedAt: number;
        value: any;
    } | undefined>;
    track(file: any, protect: any): Promise<void>;
    enqueueEvict(protect: any): Promise<void>;
    evict(protect: any): Promise<void>;
    drafts(scope: any): Promise<any>;
    saveDrafts(scope: any, rows: any): any;
    flush(): Promise<void>;
}
