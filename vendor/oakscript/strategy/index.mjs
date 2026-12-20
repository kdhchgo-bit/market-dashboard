export const STRATEGY_CONSTANTS = {
    long: 'long',
    short: 'short',
    fixed: 'fixed',
    cash: 'cash',
    percent_of_equity: 'percent_of_equity',
    commission: {
        percent: 'percent',
        cash_per_contract: 'cash_per_contract',
        cash_per_order: 'cash_per_order'
    },
    direction: {
        all: 'all',
        long: 'long',
        short: 'short'
    },
    oca: {
        none: 'none',
        cancel: 'cancel',
        reduce: 'reduce'
    }
};
export const STRATEGY_DEFAULTS = {
    pyramiding: 0,
    calc_on_order_fills: false,
    calc_on_every_tick: false,
    calc_on_every_history_tick: false,
    backtest_fill_limits_assumption: 0,
    default_qty_type: 'percent_of_equity',
    default_qty_value: 100,
    initial_capital: 100000,
    slippage: 0,
    commission_type: 'percent',
    commission_value: 0,
    process_orders_on_close: false,
    close_entries_rule: 'FIFO',
    margin_long: 100,
    margin_short: 100,
    calc_bars_count: 0,
    risk_free_rate: 2,
    use_bar_magnifier: false,
    fill_orders_on_standard_ohlc: false
};
export const STRATEGY_NUMBER_VARIABLES = [
    'position_size',
    'position_avg_price',
    'equity',
    'initial_capital',
    'netprofit',
    'netprofit_percent',
    'openprofit',
    'openprofit_percent',
    'grossprofit',
    'grossprofit_percent',
    'grossloss',
    'grossloss_percent',
    'opentrades',
    'closedtrades',
    'wintrades',
    'losstrades',
    'eventrades',
    'avg_trade',
    'avg_trade_percent',
    'avg_winning_trade',
    'avg_winning_trade_percent',
    'avg_losing_trade',
    'avg_losing_trade_percent',
    'max_drawdown',
    'max_drawdown_percent',
    'max_runup',
    'max_runup_percent',
    'max_contracts_held_all',
    'max_contracts_held_long',
    'max_contracts_held_short',
    'margin_liquidation_price'
];
export const STRATEGY_TEXT_VARIABLES = [
    'position_entry_name',
    'account_currency'
];
