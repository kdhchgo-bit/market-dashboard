export const input = {
    int (defaultValue, options = {}) {
        return {
            type: 'int',
            defaultValue,
            value: defaultValue,
            title: options.title,
            min: options.min,
            max: options.max,
            step: options.step ?? 1
        };
    },
    float (defaultValue, options = {}) {
        return {
            type: 'float',
            defaultValue,
            value: defaultValue,
            title: options.title,
            min: options.min,
            max: options.max,
            step: options.step ?? 0.1
        };
    },
    source (defaultValue = 'close', options = {}) {
        return {
            type: 'source',
            defaultValue,
            value: defaultValue,
            title: options.title,
            options: [
                'open',
                'high',
                'low',
                'close',
                'hl2',
                'hlc3',
                'ohlc4',
                'hlcc4',
                'volume'
            ]
        };
    },
    bool (defaultValue, options = {}) {
        return {
            type: 'bool',
            defaultValue,
            value: defaultValue,
            title: options.title
        };
    },
    string (defaultValue, options = {}) {
        return {
            type: 'string',
            defaultValue,
            value: defaultValue,
            title: options.title,
            options: options.options
        };
    },
    text_area (defaultValue, options = {}) {
        return {
            type: 'text_area',
            defaultValue,
            value: defaultValue,
            title: options.title
        };
    },
    timeframe (defaultValue, options = {}) {
        return {
            type: 'timeframe',
            defaultValue,
            value: defaultValue,
            title: options.title,
            options: options.options
        };
    },
    session (defaultValue, options = {}) {
        return {
            type: 'session',
            defaultValue,
            value: defaultValue,
            title: options.title,
            options: options.options
        };
    },
    symbol (defaultValue, options = {}) {
        return {
            type: 'symbol',
            defaultValue,
            value: defaultValue,
            title: options.title,
            options: options.options
        };
    },
    time (defaultValue, options = {}) {
        return {
            type: 'time',
            defaultValue,
            value: defaultValue,
            title: options.title
        };
    }
};
Object.freeze(input);
