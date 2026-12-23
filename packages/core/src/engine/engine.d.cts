// Declarations for engine.cjs, generated once from the JavaScript with tsc and kept by
// hand until the file is converted to TypeScript (core spec C12).
declare const _exports: {
    retryFailedBlocks: typeof retryFailedBlocks;
    onCardWarning: (listener: (message: string) => void) => void;
    redact: typeof redact;
    cursorJson: typeof cursorJson;
    cursorPrompt: typeof cursorPrompt;
    runCursor: typeof runCursor;
    cursorModels: typeof cursorModels;
    runOneShot: typeof runOneShot;
    runAgentTurn: typeof runAgentTurn;
    agentTurnArgs: typeof agentTurnArgs;
    oneShotArgs: typeof oneShotArgs;
    oneShotModels: typeof oneShotModels;
    grokReply: typeof grokReply;
    antigravityReply: typeof antigravityReply;
    requestSchema: typeof requestSchema;
    hardReviewBlocks: typeof hardReviewBlocks;
    gistPrompt: typeof gistPrompt;
    GIST_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            l: {
                type: string;
                maxLength: any;
            };
            i: {
                type: string;
                maxLength: any;
            };
            n: {
                type: string;
                maxLength: any;
            };
            o: {
                type: string;
                maxLength: any;
            };
            b: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        d: {
                            type: string;
                            maxLength: any;
                        };
                        g: {
                            type: string;
                            enum: string[];
                        };
                        t: {
                            type: string;
                            maxLength: any;
                        };
                        s: {
                            type: string;
                            maxLength: any;
                        };
                        w: {
                            type: string;
                            maxLength: any;
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    GIST_VERSION: number;
    GIST_LIMIT: number;
    compactSource: typeof compactSource;
    partialReply: typeof partialReply;
    CHAT_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            message: {
                type: string;
            };
        };
        required: string[];
    };
    implementPlan: typeof implementPlan;
    IMPLEMENTATION_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            status: {
                type: string;
                enum: string[];
            };
            summary: {
                type: string;
            };
        };
        required: string[];
    };
    disposePlanningSession: typeof disposePlanningSession;
    planPatchPrompt: typeof planPatchPrompt;
    parsePlanPatch: typeof parsePlanPatch;
    PLAN_PATCH_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            message: {
                type: string;
                maxLength: number;
            };
            question: {
                type: string;
                maxLength: number;
            };
            summary: {
                type: string;
                maxLength: number;
            };
            updates: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        lines: {
                            type: string;
                            items: {
                                type: string;
                                minimum: number;
                            };
                            minItems: number;
                            maxItems: number;
                        };
                        title: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        change: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        why: {
                            type: string;
                            maxLength: number;
                        };
                        id: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
            additions: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        lines: {
                            type: string;
                            items: {
                                type: string;
                                minimum: number;
                            };
                            minItems: number;
                            maxItems: number;
                        };
                        title: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        change: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        why: {
                            type: string;
                            maxLength: number;
                        };
                        afterId: {
                            type: string;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
            removals: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    minLength: number;
                    maxLength: number;
                };
            };
        };
        required: string[];
    };
    planPrompt: typeof planPrompt;
    parsePlan: typeof parsePlan;
    stepDetailPrompt: typeof stepDetailPrompt;
    parseStepDetail: typeof parseStepDetail;
    rankPrompt: typeof rankPrompt;
    parseRank: typeof parseRank;
    PLAN_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            question: {
                type: string;
                maxLength: number;
            };
            summary: {
                type: string;
                maxLength: number;
            };
            steps: {
                type: string;
                minItems: number;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        lines: {
                            type: string;
                            items: {
                                type: string;
                                minimum: number;
                            };
                            minItems: number;
                            maxItems: number;
                        };
                        title: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        change: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        why: {
                            type: string;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    STEP_DETAIL_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            before: {
                type: string;
                maxLength: number;
            };
            after: {
                type: string;
                minLength: number;
                maxLength: number;
            };
        };
        required: string[];
    };
    RANK_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            files: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    minLength: number;
                    maxLength: number;
                };
            };
        };
        required: string[];
    };
    WRITING_RULES: string;
    LABEL_RULE: string;
    flowPrompt: typeof flowPrompt;
    parseFlow: typeof parseFlow;
    FLOW_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            summary: {
                type: string;
                minLength: number;
                maxLength: number;
            };
            sections: {
                type: string;
                minItems: number;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        title: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        startLine: {
                            type: string;
                            minimum: number;
                        };
                        endLine: {
                            type: string;
                            minimum: number;
                        };
                        pseudocode: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        lineMap: {
                            type: string;
                            maxItems: number;
                            items: {
                                type: string;
                                items: {
                                    type: string;
                                    minimum: number;
                                };
                                minItems: number;
                                maxItems: number;
                            };
                        };
                    };
                    required: string[];
                };
            };
            caveats: {
                type: string;
                maxLength: number;
            };
        };
        required: string[];
    };
    FLOW_FORMAT_VERSION: number;
    reviewModel: typeof reviewModel;
    reviewDraft: typeof reviewDraft;
    writeParts: typeof writeParts;
    partPrompt: typeof partPrompt;
    clampToPart: typeof clampToPart;
    providerStatus: typeof providerStatus;
    clearProviderStatus: typeof clearProviderStatus;
    readStatus: typeof readStatus;
    cliSource: typeof cliSource;
    isSetupProblem: typeof isSetupProblem;
    simulationPrompt: typeof simulationPrompt;
    parseSimulation: typeof parseSimulation;
    SIMULATION_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            inputs: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        name: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        value: {
                            type: string;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
            steps: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        line: {
                            type: string;
                            minimum: number;
                        };
                        note: {
                            type: string;
                            maxLength: number;
                        };
                        values: {
                            type: string;
                            maxItems: number;
                            items: {
                                type: string;
                                additionalProperties: boolean;
                                properties: {
                                    name: {
                                        type: string;
                                        minLength: number;
                                        maxLength: number;
                                    };
                                    value: {
                                        type: string;
                                        maxLength: number;
                                    };
                                };
                                required: string[];
                            };
                        };
                    };
                    required: string[];
                };
            };
            output: {
                type: string;
                additionalProperties: boolean;
                properties: {
                    kind: {
                        type: string;
                        enum: string[];
                    };
                    value: {
                        type: string;
                        maxLength: number;
                    };
                };
                required: string[];
            };
            caveats: {
                type: string;
                maxLength: number;
            };
        };
        required: string[];
    };
    fastModel: typeof fastModel;
    TOOLS_SECTION: string;
    MCP_NAME: string;
    describeToolCall: typeof describeToolCall;
    requestStructured: typeof requestStructured;
    notesPrompt: typeof notesPrompt;
    parseNotes: typeof parseNotes;
    mapSummaryPrompt: typeof mapSummaryPrompt;
    parseMapSummary: typeof parseMapSummary;
    NOTES_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            files: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        purpose: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        role: {
                            type: string;
                            maxLength: number;
                        };
                        terms: {
                            type: string;
                            maxItems: number;
                            items: {
                                type: string;
                                additionalProperties: boolean;
                                properties: {
                                    term: {
                                        type: string;
                                        minLength: number;
                                        maxLength: number;
                                    };
                                    aliases: {
                                        type: string;
                                        maxItems: number;
                                        items: {
                                            type: string;
                                            minLength: number;
                                            maxLength: number;
                                        };
                                    };
                                    meaning: {
                                        type: string;
                                        minLength: number;
                                        maxLength: number;
                                    };
                                    line: {
                                        type: string;
                                        minimum: number;
                                    };
                                };
                                required: string[];
                            };
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    MAP_SUMMARY_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            overview: {
                type: string;
                minLength: number;
                maxLength: number;
            };
            clusters: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        name: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        summary: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        files: {
                            type: string;
                            maxItems: number;
                            items: {
                                type: string;
                                minLength: number;
                                maxLength: number;
                            };
                        };
                    };
                    required: string[];
                };
            };
            readingPath: {
                type: string;
                minItems: number;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        file: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        why: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    projectContextData: typeof projectContextData;
    reviewSchema: typeof reviewSchema;
    refinementContext: typeof refinementContext;
    selectionPrompt: typeof selectionPrompt;
    parseSelection: typeof parseSelection;
    SELECTION_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            blocks: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        index: {
                            type: string;
                            minimum: number;
                        };
                        reason: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    refineExplanation: typeof refineExplanation;
    reviewPrompt: typeof reviewPrompt;
    refinementPrompt: typeof refinementPrompt;
    parseReview: typeof parseReview;
    refinementSteps: typeof refinementSteps;
    REFINEMENT_VERSION: number;
    READ_COST_WEIGHT: number;
    REVIEW_SCHEMA: {
        type: string;
        additionalProperties: boolean;
        properties: {
            score: {
                type: string;
                minimum: number;
                maximum: number;
            };
            faithful: {
                type: string;
            };
            issues: {
                type: string;
                maxItems: number;
                items: {
                    type: string;
                    additionalProperties: boolean;
                    properties: {
                        section: {
                            type: string;
                            minimum: number;
                        };
                        view: {
                            type: string;
                            enum: string[];
                        };
                        severity: {
                            type: string;
                            enum: string[];
                        };
                        problem: {
                            type: string;
                            minLength: number;
                            maxLength: number;
                        };
                        suggestion: {
                            type: string;
                            maxLength: number;
                        };
                    };
                    required: string[];
                };
            };
        };
        required: string[];
    };
    listEfforts: typeof listEfforts;
    listModels: typeof listModels;
    editPrompt: typeof editPrompt;
    revisionPrompt: typeof revisionPrompt;
    refreshPrompt: typeof refreshPrompt;
    partialView: typeof partialView;
    streamCodex: typeof streamCodex;
    schemaFor: typeof schemaFor;
    lowerView: typeof lowerView;
    ORDER: string[];
    LEVELS: {
        overview: {
            label: string;
            hint: string;
            instruction: string;
        };
        logic: {
            label: string;
            hint: string;
            instruction: string;
        };
    };
    PROVIDERS: {
        codex: string;
        claude: string;
        cursor: string;
        grok: string;
        antigravity: string;
    };
    BINARIES: {
        codex: string;
        claude: string;
        cursor: string;
        grok: string;
        antigravity: string;
    };
    SCHEMA: {
        type: string;
        additionalProperties: boolean;
        required: string[];
        properties: {
            title: {
                type: string;
            };
            summary: {
                type: string;
            };
            sections: {
                type: string;
                items: any;
            };
        };
    };
    PROMPT_FORMAT_VERSION: number;
    cacheKey: typeof cacheKey;
    promptFor: typeof promptFor;
    parseResult: typeof parseResult;
    findCLI: typeof findCLI;
    cliLaunch: typeof cliLaunch;
    runProcess: typeof runProcess;
    generate: typeof generate;
    hash: typeof hash;
};
export = _exports;
declare function schemaFor(level: any): {
    type: string;
    additionalProperties: boolean;
    properties: {
        title: {
            type: string;
        };
        summary: {
            type: string;
        };
        sections: {
            type: string;
            items: any;
        };
        views: {
            type: string;
            additionalProperties: boolean;
            properties: {
                [k: string]: {
                    type: string;
                    additionalProperties: boolean;
                    required: string[];
                    properties: {
                        title: {
                            type: string;
                        };
                        summary: {
                            type: string;
                        };
                        sections: {
                            type: string;
                            items: any;
                        };
                    };
                };
            };
            required: string[];
        };
    };
    required: string[];
};
declare function requestSchema(level: any, single: any, refresh: any): {
    type: string;
    additionalProperties: boolean;
    properties: {
        title: {
            type: string;
        };
        summary: {
            type: string;
        };
        sections: {
            type: string;
            items: any;
        };
        views: {
            type: string;
            additionalProperties: boolean;
            properties: {
                [k: string]: {
                    type: string;
                    additionalProperties: boolean;
                    required: string[];
                    properties: {
                        title: {
                            type: string;
                        };
                        summary: {
                            type: string;
                        };
                        sections: {
                            type: string;
                            items: any;
                        };
                    };
                };
            };
            required: string[];
        };
    };
    required: string[];
} | {
    type: string;
    additionalProperties: boolean;
    required: string[];
    properties: {
        title: {
            type: string;
        };
        summary: {
            type: string;
        };
        sections: {
            type: string;
            minItems: any;
            maxItems: any;
            items: {
                anyOf: any;
            };
        } | {
            type: string;
            items: any;
            minItems: number;
            maxItems: number;
        };
    };
} | {
    type: string;
    additionalProperties: boolean;
    properties: {
        title: {
            type: string;
        };
        summary: {
            type: string;
        };
        sections: {
            type: string;
            maxItems: any;
            items: {
                anyOf: any;
            };
            minItems: number;
        };
        needsContext: {
            type: string;
        };
    };
    required: string[];
};
declare function lowerView(value: any, from: any, to: any): any;
declare function hash(text: any): string;
declare function cacheKey(source: any, level: any, provider: any, model?: string): string;
declare function projectContextData(source: any): string;
declare function promptFor(source: any, level: any, responseSchema?: {
    type: string;
    additionalProperties: boolean;
    properties: {
        title: {
            type: string;
        };
        summary: {
            type: string;
        };
        sections: {
            type: string;
            items: any;
        };
        views: {
            type: string;
            additionalProperties: boolean;
            properties: {
                [k: string]: {
                    type: string;
                    additionalProperties: boolean;
                    required: string[];
                    properties: {
                        title: {
                            type: string;
                        };
                        summary: {
                            type: string;
                        };
                        sections: {
                            type: string;
                            items: any;
                        };
                    };
                };
            };
            required: string[];
        };
    };
    required: string[];
}): string;
declare function editPrompt(source: any, level: any, edit: any): string;
declare function revisionPrompt(source: any, level: any, revision: any): string;
declare function compactSource(text: any, startLine?: number): any;
declare function gistPrompt(source: any, blocks: any, selected?: any): string;
declare function refreshPrompt(source: any, level: any, refresh: any): string;
declare function parseResult(raw: any, source: any, { dropInvalidLinks, validateCards }?: {
    dropInvalidLinks?: boolean | undefined;
    validateCards?: boolean | undefined;
}): {
    title: any;
    summary: any;
    sections: any;
};
declare function findCLI(provider: any, configured: any, system?: {}): Promise<any>;
declare function cliSource(binary?: string): "ChatGPT app" | "Claude Desktop" | "Codex app" | "Command line";
declare function clearProviderStatus(): void;
declare function readStatus(provider: any, { code, out, timedOut }: {
    code: any;
    out: any;
    timedOut: any;
}): {
    signedIn: null;
    problem: string;
    account?: undefined;
} | {
    signedIn: boolean;
    problem: string;
    account?: undefined;
} | {
    problem?: undefined;
    signedIn: boolean;
    account: string;
};
declare function providerStatus(provider: any, configured?: string, { fresh, system, timeout }?: {
    fresh?: boolean | undefined;
    timeout?: number | undefined;
}): Promise<any>;
declare function isSetupProblem(message: any): boolean;
declare function cliLaunch(binary: any, args: any, env?: NodeJS.ProcessEnv): {
    command: any;
    args: any;
    env: NodeJS.ProcessEnv;
};
declare function runProcess(binary: any, args: any, input: any, options?: {}): Promise<any>;
declare function implementPlan({ provider, cliPath, model, effort, cwd, prompt, signal, onProgress, onSession, mode, session, tools, fallbackPrompt }: {
    cliPath: any;
    cwd: any;
    effort: any;
    fallbackPrompt: any;
    mode?: string | undefined;
    model: any;
    onProgress: any;
    onSession: any;
    prompt: any;
    provider: any;
    session: any;
    signal: any;
    tools: any;
}): Promise<{
    summary: any;
    usage: undefined;
    session?: undefined;
}>;
declare function describeToolCall(call: any): string;
declare function partialReply(raw: any): any;
declare function partialView(raw: any): {
    title: string;
    summary: string;
    sections: never[];
};
declare function cursorPrompt(prompt: any, schema: any): string;
declare function redact(text: string): string;
declare function cursorJson(text: any): string;
declare function runCursor(binary: any, prompt: any, { cwd, model, mode, resumeId, signal, timeout, onText, onPhase, onActivity, onThinking, onSession, run }?: {
    mode?: string | undefined;
    run?: typeof runProcess | undefined;
}): Promise<{
    text: any;
    sessionId: undefined;
    model: undefined;
    usage: undefined;
}>;
declare function cursorModels(binary: any, signal: any, run?: typeof runProcess): Promise<{
    id: string;
    label: string;
    description: string;
    isDefault: boolean;
    efforts: never[];
    effort: null;
}[]>;
interface OneShotReply {
    text: string;
    model?: string | undefined;
    sessionId?: string | undefined;
    usage?: { input: number; output: number; cacheRead: number } | undefined;
}
type AgentTurnMode = 'answer' | 'chat' | 'work';
interface AgentTurnOptions {
    cwd?: string;
    model?: string;
    effort?: string | null;
    mode?: AgentTurnMode;
    resumeId?: string;
    signal?: AbortSignal;
    timeout?: number;
    onActivity?: (phase: string) => void;
    run?: (binary: string, args: string[], input: string, options: object) => Promise<string>;
    home?: string;
}
declare function agentTurnArgs(provider: string, schema: unknown, options?: { model?: string; effort?: string | null; mode?: AgentTurnMode; resumeId?: string; home?: string }): string[];
declare function runAgentTurn(binary: string, provider: string, prompt: string, schema: unknown, options?: AgentTurnOptions): Promise<OneShotReply>;
declare function oneShotArgs(provider: string, schema: unknown, options?: { model?: string; effort?: string | null }): string[];
declare function grokReply(out: string): OneShotReply;
declare function antigravityReply(out: string): OneShotReply;
declare function runOneShot(binary: string, provider: string, prompt: string, schema: unknown, options?: {
    cwd?: string;
    model?: string;
    effort?: string | null;
    signal?: AbortSignal;
    timeout?: number;
    onActivity?: (phase: string) => void;
    run?: (binary: string, args: string[], input: string, options: object) => Promise<string>;
}): Promise<OneShotReply>;
declare function oneShotModels(provider: string, binary: string, signal?: AbortSignal, run?: (binary: string, args: string[], input: string, options: object) => Promise<string>): Promise<{
    id: string;
    label: string;
    description: string;
    isDefault: boolean;
    efforts: { reasoningEffort: string }[];
    effort: string | null;
}[]>;
declare function streamCodex(binary: any, prompt: any, schema: any, { cwd, signal, onText, onPhase, model, effort, listModels, tools, planning, onUsage, onQuestion, execution, resumeId, onSession, onActivity, heartbeatMs, idleNoticeMs }: {
    cwd: any;
    effort?: string | undefined;
    execution: any;
    heartbeatMs?: number | undefined;
    idleNoticeMs?: number | undefined;
    listModels?: boolean | undefined;
    model: any;
    onActivity: any;
    onPhase: any;
    onQuestion: any;
    onSession: any;
    onText: any;
    onUsage: any;
    planning?: boolean | undefined;
    resumeId: any;
    signal: any;
    tools: any;
}): Promise<any>;
declare function listModels(provider: any, cliPath: any, signal: any): Promise<any>;
declare function listEfforts(provider: any, model: any, cliPath: any, signal: any): Promise<any>;
declare function fastModel(provider: any, cliPath?: string, preference?: string): Promise<{
    model: any;
    effort: string | null;
} | {
    model?: undefined;
    effort: string;
} | undefined>;
declare function reviewModel(provider: any, cliPath: string | undefined, mainModel: string | undefined, preference: string | undefined, catalog?: any): Promise<{
    model: any;
    effort: string | null;
} | undefined>;
declare const refinementSteps: (value: any) => number;
declare function reviewSchema(): {
    type: string;
    additionalProperties: boolean;
    properties: {
        score: {
            type: string;
            minimum: number;
            maximum: number;
        };
        faithful: {
            type: string;
        };
        issues: {
            type: string;
            maxItems: number;
            items: {
                type: string;
                additionalProperties: boolean;
                properties: {
                    section: {
                        type: string;
                        minimum: number;
                    };
                    view: {
                        type: string;
                        enum: string[];
                    };
                    severity: {
                        type: string;
                        enum: string[];
                    };
                    problem: {
                        type: string;
                        minLength: number;
                        maxLength: number;
                    };
                    suggestion: {
                        type: string;
                        maxLength: number;
                    };
                };
                required: string[];
            };
        };
    };
    required: string[];
};
declare function refinementContext(source: any, level: any, { edit, revision, sourceRefresh }?: {}): string;
declare function selectionPrompt(task: any, candidate: any, allowed: any): string;
declare function parseSelection(raw: any, candidate: any, allowed: any): any;
declare function reviewPrompt(task: any, candidate: any, role: any, compact?: boolean): string;
declare function parseReview(raw: any, candidate: any, { level }?: {}): {
    score: any;
    faithful: any;
    issues: any;
};
declare function refinementPrompt(task: any, candidate: any, reports: any, step: any, steps: any): string;
declare function refineExplanation({ initial, steps, signal, evaluate, revise, onProgress, tokenExcess }: {
    evaluate: any;
    initial: any;
    onProgress: any;
    revise: any;
    signal: any;
    steps: any;
    tokenExcess?: (() => never[]) | undefined;
}): Promise<any>;
declare function notesPrompt(batch: any): string;
declare function parseNotes(raw: any, batch: any): {};
declare function mapSummaryPrompt(data: any): string;
declare function parseMapSummary(raw: any, files: any): {
    overview: any;
    clusters: any;
    readingPath: any;
};
declare function simulationPrompt({ functionName, functionText, functionStart, testName, testText, testStart, language, projectContext }: {
    functionName: any;
    functionStart: any;
    functionText: any;
    language: any;
    projectContext: any;
    testName: any;
    testStart: any;
    testText: any;
}): string;
declare function parseSimulation(raw: any, firstLine: any, lastLine: any): {
    inputs: any;
    steps: any;
    output: any;
    caveats: any;
};
declare function planPrompt({ context, goal, previous, feedback }: {
    context: any;
    feedback: any;
    goal: any;
    previous: any;
}): string;
declare function planPatchPrompt({ plan, text, context, conversation }: {
    context?: string | undefined;
    conversation?: string | undefined;
    plan: any;
    text: any;
}): string;
declare function parsePlanPatch(raw: any): any;
declare function parsePlan(raw: any): {
    question?: any;
    summary: any;
    steps: any;
};
declare function stepDetailPrompt({ step, before, source, goal }: {
    before: any;
    goal: any;
    source: any;
    step: any;
}): string;
declare function parseStepDetail(raw: any): {
    before: any;
    after: any;
};
declare function rankPrompt({ goal, overview, lines }: {
    goal: any;
    lines: any;
    overview: any;
}): string;
declare function parseRank(raw: any, known: any): any;
declare function flowPrompt({ query, files, links, overview }: {
    files: any;
    links: any;
    overview: any;
    query: any;
}): string;
declare function parseFlow(raw: any, files: any): {
    summary: any;
    sections: any;
    caveats: any;
};
declare function disposePlanningSession(session: any): void;
declare function requestStructured({ prompt, schema, provider, cliPath, model, effort, signal, onProgress: listener, onUsage, showPreview, partial, tools, readRoot, planning, session, onQuestion, recoveryContext }: {
    cliPath: any;
    effort?: string | null | undefined;
    model?: string | undefined;
    onProgress: any;
    onQuestion: any;
    onUsage: any;
    partial?: boolean | undefined;
    planning?: boolean | undefined;
    prompt: any;
    provider: any;
    readRoot: any;
    recoveryContext?: string | undefined;
    schema: any;
    session: any;
    showPreview?: boolean | undefined;
    signal: any;
    tools: any;
}): Promise<{
    raw: any;
    actualModel: string | undefined;
    toolCalls: number;
    usage?: {
        input: any;
        cacheWrite: any;
        cacheRead: any;
        output: any;
        costUsd: any;
    } | undefined;
    nativeSession?: {
        provider: any;
        id: any;
        cwd: any;
        model?: string | undefined;
    } | undefined;
}>;
declare function partPrompt(base: any, parts: any, index: any): string;
declare function clampToPart(view: any, part: any): any;
declare function writeParts({ level, parts, writer, source, tools, signal, onProgress, parallel }: {
    level: any;
    onProgress: any;
    parallel: any;
    parts: any;
    signal: any;
    source: any;
    tools: any;
    writer: any;
}): Promise<{
    raw: string;
    actualModel: any;
    toolCalls: any;
    parts: any;
}>;
declare function generate({ source, level, provider, cliPath, model, effort, signal, onProgress, onUsage, onFocusedRefresh, readRoot, gist, edit, revision, sourceRefresh, initialDraft, refinementSteps: requestedSteps, tools, fast, parts, parallel, background, review }: {
    background?: boolean | undefined;
    cliPath: any;
    edit: any;
    effort?: string | null | undefined;
    fast: any;
    gist: any;
    initialDraft: any;
    level: any;
    model?: string | undefined;
    onFocusedRefresh: any;
    onProgress: any;
    onUsage: any;
    parallel?: number | undefined;
    parts: any;
    provider: any;
    readRoot: any;
    refinementSteps?: number | undefined;
    review: any;
    revision: any;
    signal: any;
    source: any;
    sourceRefresh: any;
    tools: any;
}): Promise<any>;
declare function hardReviewBlocks(source: any, sections: any, allowed: any): any;
declare function reviewDraft({ initial, source, level, provider, cliPath, model, effort, fast, review, steps: requestedSteps, signal, onProgress, onUsage, edit, revision, sourceRefresh }: {
    cliPath: any;
    edit: any;
    effort?: null | undefined;
    fast: any;
    initial: any;
    level: any;
    model?: string | undefined;
    onProgress: any;
    onUsage: any;
    provider: any;
    review: any;
    revision: any;
    signal: any;
    source: any;
    sourceRefresh: any;
    steps: any;
}): Promise<any>;

declare function retryFailedBlocks(result: any, options: {
    source: any;
    level: string;
    request: (prompt: string, schema: any) => Promise<{ raw: string }>;
    signal?: AbortSignal;
    onProgress?: (update: any) => void;
}): Promise<any>;
