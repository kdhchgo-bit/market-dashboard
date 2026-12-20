const MUTATORS = new Set([
    'push',
    'pop',
    'shift',
    'unshift',
    'splice',
    'sort',
    'reverse',
    'fill',
    'copyWithin',
    'set',
    'delete',
    'clear',
    'add'
]);
const KEYWORDS = new Set([
    'break',
    'case',
    'catch',
    'class',
    'const',
    'continue',
    'debugger',
    'default',
    'delete',
    'do',
    'else',
    'export',
    'extends',
    'finally',
    'for',
    'function',
    'if',
    'import',
    'in',
    'instanceof',
    'let',
    'new',
    'return',
    'super',
    'switch',
    'this',
    'throw',
    'try',
    'typeof',
    'var',
    'void',
    'while',
    'with',
    'yield',
    'await',
    'of',
    'true',
    'false',
    'null',
    'undefined',
    'async',
    'static',
    'get'
]);
function tokenize(src) {
    const out = [];
    let i = 0;
    const n = src.length;
    const regexAllowed = ()=>{
        const last = out[out.length - 1];
        if (!last) return true;
        if (last.kind === 'num' || last.kind === 'str') return false;
        if (last.kind === 'id') return KEYWORDS.has(last.text) && ![
            'this',
            'super',
            'true',
            'false',
            'null',
            'undefined'
        ].includes(last.text);
        return ![
            ')',
            ']',
            '}'
        ].includes(last.text);
    };
    while(i < n){
        const ch = src[i];
        if (/\s/.test(ch)) {
            i++;
        } else if (ch === '/' && src[i + 1] === '/') {
            while(i < n && src[i] !== '\n')i++;
        } else if (ch === '/' && src[i + 1] === '*') {
            i = src.indexOf('*/', i + 2);
            i = i < 0 ? n : i + 2;
        } else if (ch === '"' || ch === "'") {
            i++;
            while(i < n && src[i] !== ch)i += src[i] === '\\' ? 2 : 1;
            i++;
            out.push({
                kind: 'str',
                text: ''
            });
        } else if (ch === '`') {
            i++;
            let depth = 0;
            const inner = [];
            let part = '';
            while(i < n){
                if (depth === 0 && src[i] === '\\') {
                    i += 2;
                    continue;
                }
                if (depth === 0 && src[i] === '`') break;
                if (depth === 0 && src[i] === '$' && src[i + 1] === '{') {
                    depth = 1;
                    i += 2;
                    continue;
                }
                if (depth > 0) {
                    if (src[i] === '{') depth++;
                    if (src[i] === '}' && --depth === 0) {
                        inner.push(part);
                        part = '';
                        i++;
                        continue;
                    }
                    part += src[i];
                }
                i++;
            }
            i++;
            out.push({
                kind: 'str',
                text: ''
            });
            for (const code of inner){
                out.push({
                    kind: 'punct',
                    text: '('
                });
                out.push(...tokenize(code));
                out.push({
                    kind: 'punct',
                    text: ')'
                });
            }
        } else if (ch === '/' && regexAllowed()) {
            i++;
            let inClass = false;
            while(i < n && (src[i] !== '/' || inClass)){
                if (src[i] === '\\') i++;
                else if (src[i] === '[') inClass = true;
                else if (src[i] === ']') inClass = false;
                i++;
            }
            i++;
            while(i < n && /[a-z]/i.test(src[i]))i++;
            out.push({
                kind: 'str',
                text: ''
            });
        } else if (/[A-Za-z_$]/.test(ch)) {
            let j = i + 1;
            while(j < n && /[\w$]/.test(src[j]))j++;
            out.push({
                kind: 'id',
                text: src.slice(i, j)
            });
            i = j;
        } else if (/[0-9]/.test(ch) || ch === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
            let j = i + 1;
            while(j < n && /[\w.]/.test(src[j]))j++;
            out.push({
                kind: 'num',
                text: src.slice(i, j)
            });
            i = j;
        } else {
            const three = src.slice(i, i + 4);
            const op = [
                '>>>=',
                '...',
                '===',
                '!==',
                '**=',
                '<<=',
                '>>=',
                '&&=',
                '||=',
                '??=',
                '>>>',
                '=>',
                '==',
                '!=',
                '<=',
                '>=',
                '&&',
                '||',
                '??',
                '?.',
                '++',
                '--',
                '+=',
                '-=',
                '*=',
                '/=',
                '%=',
                '&=',
                '|=',
                '^=',
                '**',
                '<<',
                '>>'
            ].find((o)=>three.startsWith(o));
            const text = op ?? ch;
            out.push({
                kind: 'punct',
                text
            });
            i += text.length;
        }
    }
    return out;
}
const ASSIGN = new Set([
    '=',
    '+=',
    '-=',
    '*=',
    '/=',
    '%=',
    '**=',
    '<<=',
    '>>=',
    '>>>=',
    '&=',
    '|=',
    '^=',
    '&&=',
    '||=',
    '??='
]);
function declaredNames(t) {
    const names = new Set();
    const addUntil = (start, stop)=>{
        let depth = 0;
        for(let k = start; k < t.length; k++){
            const tok = t[k];
            if (tok.kind === 'punct' && [
                '(',
                '[',
                '{'
            ].includes(tok.text)) depth++;
            if (tok.kind === 'punct' && [
                ')',
                ']',
                '}'
            ].includes(tok.text)) {
                if (depth === 0) return;
                depth--;
            }
            if (stop(tok, depth)) return;
            if (tok.kind === 'id' && !KEYWORDS.has(tok.text) && t[k - 1]?.text !== '.' && t[k + 1]?.text !== ':') names.add(tok.text);
        }
    };
    for(let k = 0; k < t.length; k++){
        const tok = t[k];
        if (tok.kind !== 'id') continue;
        if (tok.text === 'let' || tok.text === 'const' || tok.text === 'var') {
            let depth = 0;
            let naming = true;
            for(let j = k + 1; j < t.length; j++){
                const x = t[j];
                if (x.kind === 'punct' && [
                    '(',
                    '[',
                    '{'
                ].includes(x.text)) depth++;
                else if (x.kind === 'punct' && [
                    ')',
                    ']',
                    '}'
                ].includes(x.text)) {
                    if (depth === 0) break;
                    depth--;
                } else if (depth === 0 && x.text === ';') break;
                else if (depth === 0 && x.text === '=') naming = false;
                else if (depth === 0 && x.text === ',') naming = true;
                else if (depth === 0 && (x.text === 'of' || x.text === 'in')) break;
                if (naming && x.kind === 'id' && !KEYWORDS.has(x.text) && t[j + 1]?.text !== ':') names.add(x.text);
                if (!naming && depth === 0 && x.kind === 'punct' && x.text === '=>') break;
            }
        } else if ((tok.text === 'function' || tok.text === 'class') && t[k + 1]?.kind === 'id') {
            names.add(t[k + 1].text);
        } else if (tok.text === 'catch' && t[k + 1]?.text === '(') {
            addUntil(k + 2, ()=>false);
        }
    }
    for(let k = 0; k < t.length; k++){
        const tok = t[k];
        if (tok.text === '=>' && t[k - 1]?.kind === 'id') names.add(t[k - 1].text);
        if (tok.text === '=>' && t[k - 1]?.text === ')') {
            let depth = 0;
            let j = k - 1;
            for(; j >= 0; j--){
                if (t[j].text === ')') depth++;
                else if (t[j].text === '(' && --depth === 0) break;
            }
            addUntil(j + 1, ()=>false);
        }
        if (tok.text === 'function') {
            let j = k + 1;
            if (t[j]?.kind === 'id') j++;
            if (t[j]?.text === '(') addUntil(j + 1, ()=>false);
        }
    }
    return names;
}
export function outerWrites(src) {
    const t = tokenize(src);
    const inside = declaredNames(t);
    const found = new Set();
    for(let k = 0; k < t.length; k++){
        const tok = t[k];
        if (tok.kind !== 'id' || KEYWORDS.has(tok.text) || inside.has(tok.text)) continue;
        const before = t[k - 1];
        if (before && (before.text === '.' || before.text === '?.')) continue;
        if (t[k + 1]?.text === ':' && (before?.text === '{' || before?.text === ',')) continue;
        let j = k + 1;
        let members = 0;
        let firstMember = '';
        let lastMember = '';
        const memberList = [];
        while(j < t.length){
            if ((t[j].text === '.' || t[j].text === '?.') && t[j + 1]?.kind === 'id') {
                lastMember = t[j + 1].text;
                memberList.push(lastMember);
                if (members === 0) firstMember = lastMember;
                j += 2;
                members++;
            } else if (t[j].text === '[') {
                if (members === 0) firstMember = '[]';
                let depth = 0;
                for(; j < t.length; j++){
                    if (t[j].text === '[') depth++;
                    else if (t[j].text === ']' && --depth === 0) break;
                }
                j++;
                members++;
                lastMember = '[]';
                memberList.push('[]');
            } else break;
        }
        const next = t[j];
        const ns = members === 1 ? tok.text : members >= 2 ? memberList[members - 2] : '';
        if (next?.text === '(' && PINE_NAMESPACES.has(ns) && (members === 1 || members >= 2)) {
            if (NAMESPACES.has(ns) && !READS.has(lastMember)) {
                const arg = t[j + 1];
                if (arg?.kind === 'id' && !inside.has(arg.text) && !KEYWORDS.has(arg.text)) {
                    const box = t[j + 2]?.text === '.' && t[j + 3]?.text === 'value';
                    if (!box) found.add(arg.text);
                }
            }
            continue;
        }
        if (firstMember === 'value') continue;
        const written = next && ASSIGN.has(next.text) || next && (next.text === '++' || next.text === '--') || before?.text === '++' || before?.text === '--' || members > 0 && MUTATORS.has(lastMember) && next?.text === '(';
        if (written) found.add(tok.text);
    }
    return [
        ...found
    ];
}
const PINE_NAMESPACES = new Set([
    'array',
    'matrix',
    'map',
    'label',
    'line',
    'box',
    'table',
    'polyline',
    'linefill',
    'chart',
    'str',
    'math',
    'ta',
    'color',
    'request',
    'strategy',
    'input',
    'timeframe',
    'syminfo',
    'barstate',
    'session',
    'callsite',
    'taCore',
    'taStep',
    'compare',
    'plot',
    'time',
    'text',
    'ticker',
    'runtime',
    'log',
    'alert',
    'chartPoint'
]);
const NAMESPACES = new Set([
    'array',
    'matrix',
    'map'
]);
const READS = new Set([
    'get',
    'size',
    'includes',
    'indexof',
    'lastindexof',
    'sum',
    'avg',
    'max',
    'min',
    'median',
    'mode',
    'stdev',
    'variance',
    'range',
    'first',
    'last',
    'slice',
    'copy',
    'join',
    'every',
    'some',
    'abs',
    'binary_search',
    'binary_search_leftmost',
    'binary_search_rightmost',
    'covariance',
    'percentile_linear_interpolation',
    'percentile_nearest_rank',
    'percentrank',
    'standardize',
    'sort_indices',
    'from',
    'new',
    'new_float',
    'new_int',
    'new_bool',
    'new_string',
    'new_color',
    'new_line',
    'new_label',
    'new_box',
    'new_table',
    'new_linefill',
    'contains',
    'keys',
    'values',
    'rows',
    'columns',
    'elements_count',
    'row',
    'col',
    'det',
    'inv',
    'pinv',
    'rank',
    'trace',
    'transpose',
    'mult',
    'diff',
    'pow',
    'eigenvalues',
    'eigenvectors',
    'kron',
    'is_square',
    'is_zero',
    'is_binary',
    'is_symmetric',
    'is_antisymmetric',
    'is_diagonal',
    'is_antidiagonal',
    'is_identity',
    'is_triangular',
    'is_stochastic'
]);
