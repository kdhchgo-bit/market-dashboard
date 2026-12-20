const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_DAY = 86_400;
const SECONDS_PER_WEEK = 604_800;
const SECONDS_PER_MONTH = 2_628_003;
const SECONDS_365_DAYS = 365 * SECONDS_PER_DAY;
const UNIT_SECONDS = {
    S: 1,
    '': SECONDS_PER_MINUTE,
    D: SECONDS_PER_DAY,
    W: SECONDS_PER_WEEK,
    M: SECONDS_PER_MONTH
};
const SECOND_TIMEFRAMES = [
    1,
    5,
    10,
    15,
    30
];
export function in_seconds(timeframe) {
    const text = timeframe.trim();
    if (text === '') {
        throw new RangeError('timeframe.in_seconds() needs a timeframe: the chart timeframe is not known here');
    }
    const before = /^(\d*)([SDWMT]?)$/.exec(text);
    const after = before ? null : /^([SDWMT])(\d+)$/.exec(text);
    if (!before && !after) throw new RangeError(`Invalid timeframe "${timeframe}"`);
    const [digits, unit] = before ? [
        before[1],
        before[2]
    ] : [
        after[2],
        after[1]
    ];
    if (unit === 'T') return NaN;
    const multiplier = digits === '' ? 1 : Number(digits);
    return multiplier * UNIT_SECONDS[unit];
}
export function from_seconds(seconds) {
    if (Number.isNaN(seconds)) throw new RangeError('timeframe.from_seconds() needs a number of seconds');
    if (seconds >= SECONDS_365_DAYS) return '12M';
    if (seconds > 0) {
        if (seconds % SECONDS_PER_MONTH === 0) return `${seconds / SECONDS_PER_MONTH}M`;
        if (seconds % SECONDS_PER_WEEK === 0) return `${seconds / SECONDS_PER_WEEK}W`;
        if (seconds % SECONDS_PER_DAY === 0) return `${seconds / SECONDS_PER_DAY}D`;
        if (seconds % SECONDS_PER_MINUTE === 0 && seconds < SECONDS_PER_DAY) return `${seconds / SECONDS_PER_MINUTE}`;
    }
    const second = SECOND_TIMEFRAMES.find((m)=>seconds <= m);
    if (second !== undefined) return `${second}S`;
    if (seconds < SECONDS_PER_DAY) return `${Math.ceil(seconds / SECONDS_PER_MINUTE)}`;
    return `${Math.ceil(seconds / SECONDS_PER_DAY)}D`;
}
export function info(timeframe) {
    const text = timeframe.trim();
    const m = /^(\d*)([SDWMT]?)$/.exec(text);
    if (!m || text === '') throw new RangeError(`Invalid timeframe "${timeframe}"`);
    const unit = m[2];
    const multiplier = m[1] === '' ? 1 : Number(m[1]);
    return {
        period: unit === '' ? String(multiplier) : `${multiplier}${unit}`,
        multiplier,
        isintraday: unit === '' || unit === 'S' || unit === 'T',
        isdaily: unit === 'D',
        isweekly: unit === 'W',
        ismonthly: unit === 'M',
        isminutes: unit === '',
        isseconds: unit === 'S',
        isticks: unit === 'T',
        isdwm: unit === 'D' || unit === 'W' || unit === 'M'
    };
}
