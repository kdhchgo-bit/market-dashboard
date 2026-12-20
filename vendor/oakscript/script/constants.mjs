export const shape = {
    xcross: 'xcross',
    cross: 'cross',
    triangleup: 'triangleup',
    triangledown: 'triangledown',
    flag: 'flag',
    circle: 'circle',
    arrowup: 'arrowup',
    arrowdown: 'arrowdown',
    labelup: 'labelup',
    labeldown: 'labeldown',
    square: 'square',
    diamond: 'diamond'
};
export const location = {
    abovebar: 'abovebar',
    belowbar: 'belowbar',
    top: 'top',
    bottom: 'bottom',
    absolute: 'absolute'
};
export const size = {
    auto: 'auto',
    tiny: 'tiny',
    small: 'small',
    normal: 'normal',
    large: 'large',
    huge: 'huge'
};
export const xloc = {
    bar_index: 'bar_index',
    bar_time: 'bar_time',
    pane: 'pane'
};
export const yloc = {
    price: 'price',
    abovebar: 'abovebar',
    belowbar: 'belowbar'
};
export const extend = {
    none: 'none',
    left: 'left',
    right: 'right',
    both: 'both'
};
export const display = {
    none: 'none',
    all: 'all',
    data_window: 'data_window',
    status_line: 'status_line',
    pane: 'pane'
};
export const format = {
    inherit: 'inherit',
    price: 'price',
    volume: 'volume',
    percent: 'percent',
    mintick: 'mintick'
};
export const font = {
    family_default: 'default',
    family_monospace: 'monospace'
};
export const scale = {
    right: 'right',
    left: 'left',
    none: 'none'
};
export const order = {
    ascending: 'ascending',
    descending: 'descending'
};
export const adjustment = {
    none: 'none',
    splits: 'splits',
    dividends: 'dividends'
};
const CURRENCIES = [
    'AED',
    'ARS',
    'AUD',
    'BDT',
    'BHD',
    'BRL',
    'BTC',
    'CAD',
    'CHF',
    'CLP',
    'CNY',
    'COP',
    'CZK',
    'DKK',
    'EGP',
    'ETH',
    'EUR',
    'GBP',
    'GEL',
    'HKD',
    'HUF',
    'IDR',
    'ILS',
    'INR',
    'ISK',
    'JPY',
    'KES',
    'KRW',
    'KWD',
    'LKR',
    'MAD',
    'MXN',
    'MYR',
    'NGN',
    'NOK',
    'NZD',
    'PEN',
    'PHP',
    'PKR',
    'PLN',
    'QAR',
    'RON',
    'RSD',
    'RUB',
    'SAR',
    'SEK',
    'SGD',
    'THB',
    'TND',
    'TRY',
    'TWD',
    'USD',
    'USDT',
    'VES',
    'VND',
    'ZAR'
];
export const currency = {
    ...Object.fromEntries(CURRENCIES.map((c)=>[
            c,
            c
        ])),
    NONE: 'NONE'
};
export const labelStyles = {
    style_none: 'none',
    style_xcross: 'xcross',
    style_cross: 'cross',
    style_triangleup: 'triangleup',
    style_triangledown: 'triangledown',
    style_flag: 'flag',
    style_circle: 'circle',
    style_arrowup: 'arrowup',
    style_arrowdown: 'arrowdown',
    style_label_up: 'label_up',
    style_label_down: 'label_down',
    style_label_left: 'label_left',
    style_label_right: 'label_right',
    style_label_lower_left: 'label_lower_left',
    style_label_lower_right: 'label_lower_right',
    style_label_upper_left: 'label_upper_left',
    style_label_upper_right: 'label_upper_right',
    style_label_center: 'label_center',
    style_square: 'square',
    style_diamond: 'diamond',
    style_text_outline: 'text_outline'
};
export const lineStyles = {
    style_solid: 'solid',
    style_dotted: 'dotted',
    style_dashed: 'dashed',
    style_arrow_left: 'arrow_left',
    style_arrow_right: 'arrow_right',
    style_arrow_both: 'arrow_both'
};
export const daysOfWeek = {
    sunday: 1,
    monday: 2,
    tuesday: 3,
    wednesday: 4,
    thursday: 5,
    friday: 6,
    saturday: 7
};
