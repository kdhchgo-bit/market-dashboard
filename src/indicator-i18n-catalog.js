/**
 * Indicator Bilingual Metadata, Search & Favorites Catalog (S11)
 *
 * Provides Korean + English bilingual names, aliases, categories, concise
 * Korean descriptions, source attributions, Korean/English/Choseong search,
 * and localStorage-backed favorites for:
 *  - openalgo-charts built-in indicators (113, Apache-2.0)
 *  - MarketDesk custom indicators (ewo, elliott-auto)
 *  - lightweight-charts-indicators catalog (45, MIT)
 */

export const INDICATOR_FAVORITES_STORAGE_KEY = 'market-desk-ind-favorites';
export const PINE_CATALOG_FAVORITES_STORAGE_KEY = 'market-desk-pine-catalog-favorites';

const SRC_OAC = 'openalgo-charts (Apache-2.0) · TradingView 기술적 분석 정의';
const SRC_LWC = 'lightweight-charts-indicators (MIT) · TradingView 기술적 분석 정의';
const SRC_DESK = 'MarketDesk 내장 지표 · 엘리어트 파동 이론';

export const CATEGORY_KO_MAP = Object.freeze({
  trend: '추세',
  momentum: '모멘텀',
  volatility: '변동성',
  volume: '거래량',
  other: '기타',
  추세: '추세',
  모멘텀: '모멘텀',
  변동성: '변동성',
  거래량: '거래량',
  기타: '기타',
});

export const INDICATOR_CATEGORIES = Object.freeze([
  '전체',
  '즐겨찾기',
  '추세',
  '모멘텀',
  '변동성',
  '거래량',
  '기타',
]);

/**
 * Full bilingual dictionary keyed by indicator ID (covers both openalgo-charts
 * and vendor/lwc-indicators IDs).
 */
export const INDICATOR_I18N_MAP = Object.freeze({
  // === Moving Averages & Trend ===
  sma: {
    ko: '단순이동평균',
    en: 'Simple Moving Average (SMA)',
    aliases: ['이평선', '단순이평', '이동평균', 'MA', 'SMA'],
    category: '추세',
    desc: '지정 기간 종가의 산술 평균을 계산해 추세 방향과 지지·저항을 파악합니다.',
    source: SRC_OAC,
  },
  ema: {
    ko: '지수이동평균',
    en: 'Exponential Moving Average (EMA)',
    aliases: ['지수이평', '이평선', 'EMA'],
    category: '추세',
    desc: '최근 가격에 더 높은 가중치를 부여해 추세 전환에 빠르게 반응하는 이동평균입니다.',
    source: SRC_OAC,
  },
  wma: {
    ko: '가중이동평균',
    en: 'Weighted Moving Average (WMA)',
    aliases: ['가중이평', '선형가중', 'WMA'],
    category: '추세',
    desc: '최근 봉일수록 선형적으로 큰 가중치를 부여해 계산하는 이동평균입니다.',
    source: SRC_OAC,
  },
  dema: {
    ko: '이중 지수이동평균',
    en: 'Double EMA (DEMA)',
    aliases: ['이중이평', '더블이평', 'DEMA'],
    category: '추세',
    desc: 'EMA의 지연을 줄이기 위해 2×EMA − EMA(EMA) 공식을 적용한 이동평균입니다.',
    source: SRC_OAC,
  },
  tema: {
    ko: '삼중 지수이동평균',
    en: 'Triple EMA (TEMA)',
    aliases: ['삼중이평', '트리플이평', 'TEMA'],
    category: '추세',
    desc: '세 번 평활화된 EMA 조합으로 지연을 최소화해 추세 변화를 빠르게 포착합니다.',
    source: SRC_OAC,
  },
  hma: {
    ko: '헐 이동평균',
    en: 'Hull Moving Average (HMA)',
    aliases: ['헐이평', 'Hull', 'HMA'],
    category: '추세',
    desc: 'WMA를 이중 조합해 지연을 줄이면서 매끄러운 추세선을 제공합니다.',
    source: SRC_OAC,
  },
  vwma: {
    ko: '거래량 가중 이동평균',
    en: 'Volume Weighted Moving Average (VWMA)',
    aliases: ['거래량가중이평', '거래량이평', 'VWMA'],
    category: '거래량',
    desc: '각 봉의 거래량을 가중치로 반영해 거래가 실린 가격대를 중시하는 이동평균입니다.',
    source: SRC_OAC,
  },
  smma: {
    ko: '평활 이동평균',
    en: 'Smoothed Moving Average (SMMA)',
    aliases: ['평활이평', 'RMA', 'SMMA'],
    category: '추세',
    desc: '과거 데이터를 길게 반영해 노이즈를 줄인 완만한 이동평균(RMA)입니다.',
    source: SRC_OAC,
  },
  alma: {
    ko: '아르노 르구 이동평균',
    en: 'Arnaud Legoux Moving Average (ALMA)',
    aliases: ['가우시안이평', 'ALMA'],
    category: '추세',
    desc: '가우시안 분포 가중치를 적용해 반응 속도와 평활도의 균형을 맞춘 이동평균입니다.',
    source: SRC_OAC,
  },
  kama: {
    ko: '카우프만 적응형 이동평균',
    en: "Kaufman's Adaptive Moving Average (KAMA)",
    aliases: ['적응형이평', '카우프만', 'KAMA'],
    category: '추세',
    desc: '시장 효율성 비율(ER)에 따라 추세장에서는 빠르게, 횡보장에서는 느리게 반응합니다.',
    source: SRC_OAC,
  },
  lsma: {
    ko: '최소제곱 이동평균',
    en: 'Least Squares Moving Average (LSMA)',
    aliases: ['선형회귀이평', 'LSMA'],
    category: '추세',
    desc: '지정 구간의 선형 회귀선 끝점을 연결해 추세 기울기를 반영합니다.',
    source: SRC_OAC,
  },
  zlema: {
    ko: '제로 래그 지수이동평균',
    en: 'Zero Lag EMA (ZLEMA)',
    aliases: ['무지연이평', 'ZLEMA'],
    category: '추세',
    desc: '가격 지연 성분을 사전 보정한 뒤 EMA를 계산해 후행성을 줄입니다.',
    source: SRC_OAC,
  },
  vidya: {
    ko: '변동성 지수 동적 평균',
    en: 'Variable Index Dynamic Average (VIDYA)',
    aliases: ['동적이평', 'VIDYA'],
    category: '추세',
    desc: 'CMO 변동성에 따라 평활 계수를 동적으로 조절하는 적응형 이동평균입니다.',
    source: SRC_OAC,
  },
  t3: {
    ko: '틸슨 T3 이동평균',
    en: 'T3 Average',
    aliases: ['T3이평', '틸슨', 'T3'],
    category: '추세',
    desc: '6중 EMA 평활을 결합해 지연은 줄이고 매우 부드러운 곡선을 그립니다.',
    source: SRC_OAC,
  },
  'mcginley-dynamic': {
    ko: '맥긴리 다이내믹',
    en: 'McGinley Dynamic',
    aliases: ['맥긴리', '동적평균'],
    category: '추세',
    desc: '시장 속도에 맞춰 자동으로 추적 속도를 조절해 휩소를 줄이는 이동평균입니다.',
    source: SRC_OAC,
  },
  median: {
    ko: '중앙값 밴드',
    en: 'Median',
    aliases: ['미디안', '중위값'],
    category: '추세',
    desc: '지정 기간 가격의 중앙값과 ATR 밴드를 표시해 추세 중심을 보여줍니다.',
    source: SRC_OAC,
  },
  'ma-cross': {
    ko: '이동평균 교차',
    en: 'MA Cross',
    aliases: ['골든크로스', '데드크로스', '이평교차'],
    category: '추세',
    desc: '단기·장기 이동평균선의 교차 지점을 표시해 추세 전환 신호를 포착합니다.',
    source: SRC_OAC,
  },
  'ma-ribbon': {
    ko: '이동평균 리본',
    en: 'Moving Average Ribbon',
    aliases: ['이평리본', '그물망차트'],
    category: '추세',
    desc: '다중 기간 이동평균선을 겹쳐 추세 강도와 확산·수렴을 시각화합니다.',
    source: SRC_OAC,
  },
  'ma-channel': {
    ko: '이동평균 채널',
    en: 'Moving Average Channel',
    aliases: ['이평채널'],
    category: '변동성',
    desc: '고가·저가 이동평균으로 상·하단 채널을 형성해 추세 돌파를 확인합니다.',
    source: SRC_OAC,
  },
  'hull-suite': {
    ko: '헐 스위트',
    en: 'Hull Suite',
    aliases: ['헐추세', 'Hull'],
    category: '추세',
    desc: '헐 이동평균 기반 리본 색상 변화로 상승·하락 추세를 직관적으로 표시합니다.',
    source: SRC_OAC,
  },
  twap: {
    ko: '시간 가중 평균 가격',
    en: 'Time Weighted Average Price (TWAP)',
    aliases: ['시간가중평균', 'TWAP'],
    category: '추세',
    desc: '세션 동안 시간 기준으로 균등 가중한 평균 가격을 계산합니다.',
    source: SRC_OAC,
  },
  vwap: {
    ko: '거래량 가중 평균 가격',
    en: 'Volume Weighted Average Price (VWAP)',
    aliases: ['거래량가중평균', '브이왑', 'VWAP'],
    category: '거래량',
    desc: '거래량을 가중치로 누적 계산한 평균 체결가로 기관 기준선으로 널리 쓰입니다.',
    source: SRC_OAC,
  },
  supertrend: {
    ko: '슈퍼트렌드',
    en: 'Supertrend',
    aliases: ['슈퍼추세', 'ST', 'Supertrend'],
    category: '추세',
    desc: 'ATR 기반 동적 지지·저항선으로 추세 방향과 손절 기준선을 제시합니다.',
    source: SRC_OAC,
  },
  halftrend: {
    ko: '하프트렌드',
    en: 'HalfTrend',
    aliases: ['하프추세', 'HalfTrend'],
    category: '추세',
    desc: '단기 고저점과 ATR 채널을 결합해 추세 전환 시점을 빠르게 표시합니다.',
    source: SRC_OAC,
  },
  alphatrend: {
    ko: '알파트렌드',
    en: 'AlphaTrend',
    aliases: ['알파추세', 'AlphaTrend'],
    category: '추세',
    desc: 'ATR과 MFI/RSI를 결합해 거래량이 동반된 추세 지지·저항선을 계산합니다.',
    source: SRC_OAC,
  },
  'parabolic-sar': {
    ko: '파라볼릭 SAR',
    en: 'Parabolic SAR',
    aliases: ['파라볼릭', 'SAR', 'PSAR'],
    category: '추세',
    desc: '추세 진행에 따라 가속되는 점(SAR)으로 추세 반전 및 트레일링 스톱 위치를 표시합니다.',
    source: SRC_OAC,
  },
  ichimoku: {
    ko: '일목균형표',
    en: 'Ichimoku Cloud',
    aliases: ['일목', '구름대', '전환선', '기준선', 'Ichimoku'],
    category: '추세',
    desc: '전환선·기준선·선행스팬(구름대)·후행스팬으로 추세와 지지·저항을 입체적으로 분석합니다.',
    source: SRC_OAC,
  },
  alligator: {
    ko: '윌리엄스 앨리게이터',
    en: 'Williams Alligator',
    aliases: ['악어지표', '앨리게이터'],
    category: '추세',
    desc: '턱·이빨·입술 3개의 선행 평활이동평균으로 추세 형성과 횡보 구간을 구분합니다.',
    source: SRC_OAC,
  },
  'chande-kroll-stop': {
    ko: '샹드 크롤 스톱',
    en: 'Chande Kroll Stop',
    aliases: ['샹드스톱', '손절선'],
    category: '추세',
    desc: 'ATR 변동성을 반영해 롱·숏 포지션의 동적 손절 기준선을 계산합니다.',
    source: SRC_OAC,
  },
  'chandelier-exit': {
    ko: '샹들리에 엑시트',
    en: 'Chandelier Exit',
    aliases: ['샹들리에', '트레일링스톱'],
    category: '추세',
    desc: '최고가·최저가에서 ATR 배수만큼 떨어진 위치에 추세 추종 청산선을 표시합니다.',
    source: SRC_OAC,
  },
  'volatility-stop': {
    ko: '변동성 스톱',
    en: 'Volatility Stop',
    aliases: ['VStop', '변동성손절'],
    category: '추세',
    desc: 'ATR 기반 트레일링 스톱 라인으로 추세 유지 여부와 반전 시점을 보여줍니다.',
    source: SRC_OAC,
  },
  'williams-fractals': {
    ko: '윌리엄스 프랙탈',
    en: 'Williams Fractals',
    aliases: ['프랙탈', '고점저점'],
    category: '추세',
    desc: '연속 5봉 패턴에서 국소 고점·저점 반전 지점을 화살표로 표시합니다.',
    source: SRC_OAC,
  },
  'consolidation-breakout': {
    ko: '횡보 및 돌파',
    en: 'Consolidation and Breakout',
    aliases: ['박스권', '돌파'],
    category: '추세',
    desc: '가격 수렴(횡보) 구간과 상·하단 돌파 시점을 탐지해 표시합니다.',
    source: SRC_OAC,
  },
  cpr: {
    ko: '중앙 피벗 범위 (CPR)',
    en: 'CPR with Floor Pivot',
    aliases: ['피벗', '플로어피벗', 'CPR'],
    category: '추세',
    desc: '전일 고·저·종가로 중앙 피벗(TC/Pivot/BC)과 지지·저항 레벨을 계산합니다.',
    source: SRC_OAC,
  },
  'pivot-points': {
    ko: '표준 피벗 포인트',
    en: 'Pivot Points Standard',
    aliases: ['피벗포인트', '지지저항', 'Pivots'],
    category: '추세',
    desc: '이전 기간 가격을 기준으로 당일 핵심 지지(S1~S5)·저항(R1~R5)선을 표시합니다.',
    source: SRC_OAC,
  },
  'pivot-points-standard': {
    ko: '표준 피벗 포인트',
    en: 'Pivot Points Standard',
    aliases: ['피벗포인트', '지지저항', 'Pivots'],
    category: '추세',
    desc: '전통·피보나치·우디·클래식·DM·카마릴라 6종 피벗 지지·저항 레벨을 그립니다.',
    source: SRC_LWC,
  },
  zigzag: {
    ko: '지그재그',
    en: 'ZigZag',
    aliases: ['파동선', '스윙', 'ZigZag'],
    category: '추세',
    desc: '지정 변동률 이상의 주요 고점과 저점만 직선으로 연결해 노이즈를 제거합니다.',
    source: SRC_OAC,
  },
  'high-low-52-week': {
    ko: '52주 신고가/신저가',
    en: '52 Week High/Low',
    aliases: ['52주', '신고가', '신저가'],
    category: '추세',
    desc: '최근 52주 최고가와 최저가 수준을 차트 위에 수평선으로 표시합니다.',
    source: SRC_OAC,
  },
  adx: {
    ko: '평균 방향성 지수 (ADX)',
    en: 'ADX / DMI',
    aliases: ['방향성지수', '추세강도', 'ADX', 'DMI'],
    category: '추세',
    desc: '상승(+DI)·하락(-DI) 방향성과 추세 강도(ADX)를 0~100 범위로 측정합니다.',
    source: SRC_OAC,
  },
  dmi: {
    ko: '방향성 이동 지수 (DMI)',
    en: 'Directional Movement Index (DMI)',
    aliases: ['방향성지수', '+DI', '-DI', 'DMI'],
    category: '추세',
    desc: '+DI, -DI, ADX 세 선으로 매수·매도 세력 우위와 추세 강도를 동시에 확인합니다.',
    source: SRC_LWC,
  },
  aroon: {
    ko: '아룬 지표',
    en: 'Aroon',
    aliases: ['아룬', '추세시작', 'Aroon'],
    category: '추세',
    desc: '최근 고점·저점 이후 경과 기간을 비교해 추세 형성과 약화를 포착합니다.',
    source: SRC_OAC,
  },
  'aroon-oscillator': {
    ko: '아룬 오실레이터',
    en: 'Aroon Oscillator',
    aliases: ['아룬오실레이터'],
    category: '추세',
    desc: 'Aroon Up과 Aroon Down의 차이를 0선 기준으로 표시해 추세 방향을 파악합니다.',
    source: SRC_OAC,
  },
  vortex: {
    ko: '보텍스 지표',
    en: 'Vortex Indicator',
    aliases: ['소용돌이', 'VI', 'Vortex'],
    category: '추세',
    desc: 'VI+와 VI- 두 선의 교차로 새로운 상승·하락 추세의 시작을 식별합니다.',
    source: SRC_OAC,
  },
  'linreg-slope': {
    ko: '선형 회귀 기울기',
    en: 'Linear Regression Slope',
    aliases: ['회귀기울기', '추세기울기'],
    category: '추세',
    desc: '지정 기간 가격의 선형 회귀 직선 기울기를 계산해 추세 가속·둔화를 측정합니다.',
    source: SRC_OAC,
  },
  'trend-strength-index': {
    ko: '추세 강도 지수',
    en: 'Trend Strength Index',
    aliases: ['추세강도'],
    category: '추세',
    desc: '가격과 시간의 상관계수 기반으로 추세의 일관성과 강도를 수치화합니다.',
    source: SRC_OAC,
  },
  seasonality: {
    ko: '계절성 분석',
    en: 'Seasonality',
    aliases: ['계절성', '월별수익률'],
    category: '추세',
    desc: '과거 주기별 평균 수익률 패턴을 비교해 계절적 흐름을 파악합니다.',
    source: SRC_OAC,
  },

  // === Momentum ===
  rsi: {
    ko: '상대강도지수 (RSI)',
    en: 'Relative Strength Index (RSI)',
    aliases: ['알에스아이', '과매수', '과매도', 'RSI'],
    category: '모멘텀',
    desc: '상승폭과 하락폭의 비율로 과매수(70↑)·과매도(30↓) 상태를 측정하는 대표 오실레이터입니다.',
    source: SRC_OAC,
  },
  'rsi-divergence': {
    ko: 'RSI 다이버전스',
    en: 'RSI Divergence Indicator',
    aliases: ['다이버전스', '상승다이버전스', '하락다이버전스'],
    category: '모멘텀',
    desc: '가격과 RSI 간의 상승·하락 다이버전스 패턴을 자동 탐지해 표시합니다.',
    source: SRC_OAC,
  },
  'connors-rsi': {
    ko: '코너스 RSI',
    en: 'Connors RSI',
    aliases: ['단기RSI', 'CRSI'],
    category: '모멘텀',
    desc: '단기 RSI, 연속 등락 기간, 변화율 백분위를 결합한 단기 과매수·과매도 지표입니다.',
    source: SRC_OAC,
  },
  macd: {
    ko: '이동평균 수렴확산 (MACD)',
    en: 'MACD',
    aliases: ['맥디', '수렴확산', 'MACD'],
    category: '모멘텀',
    desc: '단기·장기 EMA 차이와 시그널선·히스토그램으로 추세 전환과 모멘텀을 분석합니다.',
    source: SRC_OAC,
  },
  stochastic: {
    ko: '스토캐스틱',
    en: 'Stochastic',
    aliases: ['스토캐스틱슬로우', 'Stoch', '%K', '%D'],
    category: '모멘텀',
    desc: '일정 기간 고가·저가 범위 내 현재 종가의 상대적 위치로 반전 구간을 탐색합니다.',
    source: SRC_OAC,
  },
  stoch: {
    ko: '스토캐스틱',
    en: 'Stochastic',
    aliases: ['스토캐스틱슬로우', 'Stoch', '%K', '%D'],
    category: '모멘텀',
    desc: '%K와 %D 선으로 가격 범위 내 종가 위치와 과매수·과매도 구간을 표시합니다.',
    source: SRC_LWC,
  },
  'stochastic-rsi': {
    ko: '스토캐스틱 RSI',
    en: 'Stochastic RSI',
    aliases: ['스토캐스틱알에스아이', 'StochRSI'],
    category: '모멘텀',
    desc: 'RSI 값에 스토캐스틱 공식을 적용해 일반 RSI보다 민감한 전환 신호를 제공합니다.',
    source: SRC_OAC,
  },
  'stoch-rsi': {
    ko: '스토캐스틱 RSI',
    en: 'Stochastic RSI',
    aliases: ['스토캐스틱알에스아이', 'StochRSI'],
    category: '모멘텀',
    desc: 'RSI에 스토캐스틱을 적용해 단기 과매수·과매도 전환을 민감하게 포착합니다.',
    source: SRC_LWC,
  },
  cci: {
    ko: '상품채널지수 (CCI)',
    en: 'Commodity Channel Index (CCI)',
    aliases: ['씨씨아이', 'CCI'],
    category: '모멘텀',
    desc: '통계적 평균 가격 대비 현재 가격의 이탈 정도를 측정해 추세 시작과 과열을 판단합니다.',
    source: SRC_OAC,
  },
  mfi: {
    ko: '자금흐름지수 (MFI)',
    en: 'Money Flow Index (MFI)',
    aliases: ['머니플로우', '거래량RSI', 'MFI'],
    category: '모멘텀',
    desc: '가격과 거래량을 함께 반영해 자금 유입·유출 강도를 0~100으로 나타냅니다.',
    source: SRC_OAC,
  },
  momentum: {
    ko: '모멘텀',
    en: 'Momentum',
    aliases: ['추세속도', 'Mom'],
    category: '모멘텀',
    desc: '현재 종가와 N봉 전 종가의 차이로 가격 상승·하락 속도를 측정합니다.',
    source: SRC_OAC,
  },
  roc: {
    ko: '가격 변화율 (ROC)',
    en: 'Rate of Change (ROC)',
    aliases: ['변화율', '등락률', 'ROC'],
    category: '모멘텀',
    desc: 'N봉 전 대비 현재 가격의 백분율 변화량으로 모멘텀 강도를 나타냅니다.',
    source: SRC_OAC,
  },
  ppo: {
    ko: '백분율 가격 오실레이터 (PPO)',
    en: 'Percentage Price Oscillator (PPO)',
    aliases: ['비율MACD', 'PPO'],
    category: '모멘텀',
    desc: '단기·장기 EMA 차이를 백분율로 정규화해 종목 간 모멘텀 비교가 용이합니다.',
    source: SRC_OAC,
  },
  trix: {
    ko: '트릭스 (TRIX)',
    en: 'TRIX',
    aliases: ['삼중지수변화율', 'TRIX'],
    category: '모멘텀',
    desc: '삼중 지수평활 이동평균의 1기간 변화율로 단기 노이즈를 걸러낸 추세 모멘텀을 보여줍니다.',
    source: SRC_OAC,
  },
  tsi: {
    ko: '진정한 강도 지수 (TSI)',
    en: 'True Strength Index (TSI)',
    aliases: ['강도지수', 'TSI'],
    category: '모멘텀',
    desc: '가격 변화를 이중 지수평활해 추세 방향과 과매수·과매도 신호를 제공합니다.',
    source: SRC_OAC,
  },
  'awesome-oscillator': {
    ko: '어썸 오실레이터 (AO)',
    en: 'Awesome Oscillator (AO)',
    aliases: ['어썸', 'AO'],
    category: '모멘텀',
    desc: '중간값의 5봉·34봉 단순이동평균 차이로 시장 모멘텀 전환을 히스토그램으로 표시합니다.',
    source: SRC_OAC,
  },
  'balance-of-power': {
    ko: '매수·매도 세력 균형 (BOP)',
    en: 'Balance of Power (BOP)',
    aliases: ['세력균형', 'BOP'],
    category: '모멘텀',
    desc: '(종가−시가)/(고가−저가) 비율로 매수세와 매도세의 힘겨루기를 측정합니다.',
    source: SRC_OAC,
  },
  'chande-momentum': {
    ko: '샹드 모멘텀 오실레이터 (CMO)',
    en: 'Chande Momentum Oscillator (CMO)',
    aliases: ['샹드모멘텀', 'CMO'],
    category: '모멘텀',
    desc: '상승분과 하락분의 차이를 합으로 나눈 -100~+100 범위의 순수 모멘텀 지표입니다.',
    source: SRC_OAC,
  },
  'coppock-curve': {
    ko: '코폭 커브',
    en: 'Coppock Curve',
    aliases: ['코폭', '장기바닥'],
    category: '모멘텀',
    desc: '장기 ROC 합을 가중이동평균해 중장기 바닥 반전 시점을 탐색합니다.',
    source: SRC_OAC,
  },
  dpo: {
    ko: '추세제거 가격 오실레이터 (DPO)',
    en: 'Detrended Price Oscillator (DPO)',
    aliases: ['추세제거', '사이클', 'DPO'],
    category: '모멘텀',
    desc: '장기 추세를 제거하고 단기 가격 순환 주기의 고점과 저점을 부각합니다.',
    source: SRC_OAC,
  },
  'fisher-transform': {
    ko: '피셔 변환',
    en: 'Fisher Transform',
    aliases: ['피셔', 'Fisher'],
    category: '모멘텀',
    desc: '가격을 정규분포 형태로 변환해 극단적 변곡점을 날카롭게 표시합니다.',
    source: SRC_OAC,
  },
  'know-sure-thing': {
    ko: 'KST 오실레이터',
    en: 'Know Sure Thing (KST)',
    aliases: ['KST', '다중ROC'],
    category: '모멘텀',
    desc: '4개 기간의 평활 ROC를 가중 합산해 주요 추세 모멘텀 전환을 포착합니다.',
    source: SRC_OAC,
  },
  'smi-ergodic-indicator': {
    ko: 'SMI 에르고딕 지표',
    en: 'SMI Ergodic Indicator',
    aliases: ['에르고딕', 'SMI'],
    category: '모멘텀',
    desc: 'TSI 기반 이중 평활 모멘텀과 시그널선의 교차로 추세 전환을 확인합니다.',
    source: SRC_OAC,
  },
  'smi-ergodic-oscillator': {
    ko: 'SMI 에르고딕 오실레이터',
    en: 'SMI Ergodic Oscillator',
    aliases: ['에르고딕히스토그램', 'SMIO'],
    category: '모멘텀',
    desc: 'SMI 에르고딕 지표와 시그널선의 차이를 히스토그램으로 시각화합니다.',
    source: SRC_OAC,
  },
  smi: {
    ko: '스토캐스틱 모멘텀 지수 (SMI)',
    en: 'Stochastic Momentum Index (SMI)',
    aliases: ['스토캐스틱모멘텀', 'SMI'],
    category: '모멘텀',
    desc: '종가가 고저 범위의 중앙값에서 얼마나 벗어나 있는지 측정하는 개선형 스토캐스틱입니다.',
    source: SRC_OAC,
  },
  'williams-percent-r': {
    ko: '윌리엄스 %R',
    en: 'Williams Percent Range (%R)',
    aliases: ['윌리엄스R', '%R', 'WPR'],
    category: '모멘텀',
    desc: '최근 고가 대비 현재 종가의 위치를 -100~0 범위로 나타내 과매수·과매도를 판단합니다.',
    source: SRC_OAC,
  },
  'williams-r': {
    ko: '윌리엄스 %R',
    en: 'Williams %R',
    aliases: ['윌리엄스R', '%R', 'WPR'],
    category: '모멘텀',
    desc: '최근 고가 대비 종가 위치를 -100~0 범위로 표시해 과매수(-20↑)·과매도(-80↓)를 진단합니다.',
    source: SRC_LWC,
  },
  'ultimate-oscillator': {
    ko: '얼티밋 오실레이터 (UO)',
    en: 'Ultimate Oscillator (UO)',
    aliases: ['얼티밋', 'UO'],
    category: '모멘텀',
    desc: '단기·중기·장기 3개 기간의 매수 압력을 가중 결합해 거짓 신호를 줄입니다.',
    source: SRC_OAC,
  },
  'relative-vigor-index': {
    ko: '상대 활력 지수 (RVI)',
    en: 'Relative Vigor Index (RVI)',
    aliases: ['활력지수', 'RVI'],
    category: '모멘텀',
    desc: '상승장에서는 종가가 시가보다 높게 마감한다는 원리로 추세 활력을 측정합니다.',
    source: SRC_OAC,
  },
  'woodies-cci': {
    ko: '우디 CCI',
    en: 'Woodies CCI',
    aliases: ['우디씨씨아이', 'WCCI'],
    category: '모멘텀',
    desc: '장기 CCI와 단기 터보 CCI를 함께 표시해 추세 지속과 반전 패턴을 분석합니다.',
    source: SRC_OAC,
  },
  'special-k': {
    ko: '프링 스페셜 K',
    en: "Pring's Special K",
    aliases: ['스페셜K', '프링'],
    category: '모멘텀',
    desc: '단기·중기·장기 ROC를 모두 통합해 대세 추세의 변곡점을 포착합니다.',
    source: SRC_OAC,
  },
  'elder-ray': {
    ko: '엘더 레이 지수',
    en: 'Elder-Ray Index',
    aliases: ['불파워', '베어파워', '엘더레이'],
    category: '모멘텀',
    desc: 'EMA 대비 고가(Bull Power)와 저가(Bear Power)로 매수·매도 세력 강도를 분리 측정합니다.',
    source: SRC_OAC,
  },
  'schaff-trend-cycle': {
    ko: '샤프 추세 사이클 (STC)',
    en: 'Schaff Trend Cycle (STC)',
    aliases: ['샤프사이클', 'STC'],
    category: '모멘텀',
    desc: 'MACD에 이중 스토캐스틱을 결합해 추세 전환을 더 빠르게 감지합니다.',
    source: SRC_OAC,
  },
  wavetrend: {
    ko: '웨이브트렌드',
    en: 'WaveTrend',
    aliases: ['웨이브트렌드프로', 'WT', 'LazyBear'],
    category: '모멘텀',
    desc: '평활화된 대표가격 오실레이터 교차로 과매수·과매도 반전 구간을 포착합니다.',
    source: SRC_OAC,
  },
  ewo: {
    ko: '엘리어트 파동 오실레이터 (EWO)',
    en: 'Elliott Wave Oscillator (EWO)',
    aliases: ['엘리어트', '엘리엇', '엘리엇파동', '파동오실레이터', 'EWO'],
    category: '모멘텀',
    desc: '중간값의 5봉·35봉 단순이동평균 차이로 엘리어트 3파 정점과 다이버전스를 분석합니다.',
    source: SRC_DESK,
  },
  'elliott-auto': {
    ko: '자동 엘리어트 파동',
    en: 'Auto Elliott Wave',
    aliases: ['엘리어트파동', '엘리엇', '엘리엇파동', '충격파', 'ABC조정', '파동카운트'],
    category: '추세',
    desc: '불변 규칙을 검증해 상승·하락 5파 충격파와 ABC 조정파를 차트에 자동 작도합니다.',
    source: SRC_DESK,
  },

  // === Volatility ===
  bollinger: {
    ko: '볼린저 밴드',
    en: 'Bollinger Bands (BB)',
    aliases: ['볼밴', '표준편차밴드', 'BB'],
    category: '변동성',
    desc: '이동평균 중심선과 상·하단 표준편차 밴드로 변동성 확장·수축과 과열 구간을 파악합니다.',
    source: SRC_OAC,
  },
  bb: {
    ko: '볼린저 밴드',
    en: 'Bollinger Bands (BB)',
    aliases: ['볼밴', '표준편차밴드', 'BB'],
    category: '변동성',
    desc: '이동평균 중심선과 상·하단 표준편차 밴드로 변동성과 상대적 고저를 분석합니다.',
    source: SRC_LWC,
  },
  'bollinger-percent-b': {
    ko: '볼린저 밴드 %B',
    en: 'Bollinger Bands %b',
    aliases: ['볼밴%B', '퍼센트B', '%B'],
    category: '변동성',
    desc: '볼린저 밴드 상·하단 대비 현재 가격의 상대 위치를 백분율로 수치화합니다.',
    source: SRC_OAC,
  },
  'bollinger-bandwidth': {
    ko: '볼린저 밴드폭',
    en: 'Bollinger BandWidth',
    aliases: ['볼밴폭', '스퀴즈', 'BBW'],
    category: '변동성',
    desc: '볼린저 밴드 상·하단 폭을 측정해 변동성 수축(스퀴즈) 후 급변 구간을 예고합니다.',
    source: SRC_OAC,
  },
  'bb-trend': {
    ko: '볼린저 추세 (BBTrend)',
    en: 'BBTrend',
    aliases: ['볼밴추세', 'BBTrend'],
    category: '변동성',
    desc: '단기·장기 볼린저 밴드의 차이를 이용해 추세의 방향과 강도를 측정합니다.',
    source: SRC_OAC,
  },
  atr: {
    ko: '평균 진폭 (ATR)',
    en: 'Average True Range (ATR)',
    aliases: ['변동폭', '평균진폭', 'ATR'],
    category: '변동성',
    desc: '갭을 포함한 실제 변동폭의 평균으로 시장 변동성 크기와 손절 폭 산정에 쓰입니다.',
    source: SRC_OAC,
  },
  'keltner-channel': {
    ko: '켈트너 채널',
    en: 'Keltner Channels (KC)',
    aliases: ['켈트너', 'ATR채널', 'KC'],
    category: '변동성',
    desc: 'EMA 중심선과 ATR 배수 밴드로 추세 돌파와 과열 구간을 식별합니다.',
    source: SRC_OAC,
  },
  keltner: {
    ko: '켈트너 채널',
    en: 'Keltner Channels (KC)',
    aliases: ['켈트너', 'ATR채널', 'KC'],
    category: '변동성',
    desc: 'EMA 중심선과 ATR 기반 상·하단 밴드로 변동성 채널을 그립니다.',
    source: SRC_LWC,
  },
  donchian: {
    ko: '돈치안 채널',
    en: 'Donchian Channels (DC)',
    aliases: ['돈치안', '터틀채널', '고저채널', 'DC'],
    category: '변동성',
    desc: '지정 기간 최고가와 최저가로 채널을 그려 추세 돌파 매매의 기준선을 제공합니다.',
    source: SRC_OAC,
  },
  envelope: {
    ko: '엔벨로프',
    en: 'Envelope',
    aliases: ['이격밴드', '엔벨로프밴드'],
    category: '변동성',
    desc: '이동평균선 위아래로 일정 비율(%) 채널을 그려 가격 이탈과 회귀를 판단합니다.',
    source: SRC_OAC,
  },
  'standard-error-bands': {
    ko: '표준오차 밴드',
    en: 'Standard Error Bands',
    aliases: ['회귀밴드', '표준오차'],
    category: '변동성',
    desc: '선형 회귀선 주위에 표준오차 밴드를 그려 추세 이탈 여부를 평가합니다.',
    source: SRC_OAC,
  },
  'standard-deviation': {
    ko: '표준편차',
    en: 'Standard Deviation',
    aliases: ['변동성편차', 'StdDev'],
    category: '변동성',
    desc: '평균 대비 가격 분산 정도를 계산해 시장 변동성의 확대·축소를 나타냅니다.',
    source: SRC_OAC,
  },
  'standard-error': {
    ko: '표준오차',
    en: 'Standard Error',
    aliases: ['회귀오차', 'StdErr'],
    category: '변동성',
    desc: '선형 회귀선 대비 실제 가격의 오차 크기로 추세 안정성을 측정합니다.',
    source: SRC_OAC,
  },
  'historical-volatility': {
    ko: '역사적 변동성 (HV)',
    en: 'Historical Volatility (HV)',
    aliases: ['실현변동성', 'HV'],
    category: '변동성',
    desc: '과거 로그 수익률의 연율화 표준편차로 자산의 실현 변동성 수준을 보여줍니다.',
    source: SRC_OAC,
  },
  'average-daily-range': {
    ko: '평균 일일 변동폭 (ADR)',
    en: 'Average Daily Range (ADR)',
    aliases: ['일일변동폭', 'ADR'],
    category: '변동성',
    desc: '지정 기간 고가−저가 범위의 평균으로 하루 예상 가격 변동 폭을 산출합니다.',
    source: SRC_OAC,
  },
  'choppiness-index': {
    ko: '횡보 지수 (CHOP)',
    en: 'Choppiness Index (CHOP)',
    aliases: ['횡보지수', '장세판별', 'CHOP'],
    category: '변동성',
    desc: '시장이 방향성 있는 추세장인지(38.2↓) 횡보장인지(61.8↑) 판별합니다.',
    source: SRC_OAC,
  },
  'chop-zone': {
    ko: '찹 존 (Chop Zone)',
    en: 'Chop Zone',
    aliases: ['추세색상', '횡보구간'],
    category: '변동성',
    desc: 'EMA 각도에 따라 추세 방향과 횡보 구간을 색상 막대로 직관적으로 표시합니다.',
    source: SRC_OAC,
  },
  'chaikin-volatility': {
    ko: '차이킨 변동성',
    en: 'Chaikin Volatility',
    aliases: ['차이킨변동성'],
    category: '변동성',
    desc: '고가−저가 스프레드 EMA의 변화율로 변동성 급증·둔화를 추적합니다.',
    source: SRC_OAC,
  },
  'williams-vix-fix': {
    ko: '윌리엄스 VIX 픽스',
    en: 'Williams VIX Fix',
    aliases: ['공포지수', '바닥탐지', 'VIXFix'],
    category: '변동성',
    desc: '개별 종목의 합성 변동성 급등을 측정해 시장 바닥·공포 구간을 탐색합니다.',
    source: SRC_OAC,
  },
  'volatility-squeeze': {
    ko: '변동성 스퀴즈',
    en: 'Volatility Squeeze',
    aliases: ['스퀴즈', '변동성수축'],
    category: '변동성',
    desc: '볼린저 밴드가 켈트너 채널 안으로 들어오는 에너지 응축(스퀴즈) 구간을 감지합니다.',
    source: SRC_OAC,
  },
  'mass-index': {
    ko: '매스 지수 (Mass Index)',
    en: 'Mass Index',
    aliases: ['반전돌출', 'MassIndex'],
    category: '변동성',
    desc: '고저 가격폭 확장 비율을 누적해 추세 반전 가능 구간(반전 돌출)을 포착합니다.',
    source: SRC_OAC,
  },
  'ulcer-index': {
    ko: '얼서 지수 (Ulcer Index)',
    en: 'Ulcer Index',
    aliases: ['낙폭리스크', '하방변동성'],
    category: '변동성',
    desc: '최근 고점 대비 하락 깊이와 지속 기간을 제곱평균해 하방 위험을 측정합니다.',
    source: SRC_OAC,
  },
  'relative-volatility-index': {
    ko: '상대 변동성 지수 (RVI)',
    en: 'Relative Volatility Index',
    aliases: ['변동성방향', 'RVI'],
    category: '변동성',
    desc: '가격 대신 표준편차에 RSI 공식을 적용해 변동성의 상승·하락 방향을 확인합니다.',
    source: SRC_OAC,
  },
  'range-analysis': {
    ko: '변동폭 분석',
    en: 'Range Analysis',
    aliases: ['범위분석', '레인지'],
    category: '변동성',
    desc: '봉별 가격 범위와 평균 변동폭 대비 확장 정도를 분석합니다.',
    source: SRC_OAC,
  },

  // === Volume & Open Interest ===
  volume: {
    ko: '거래량',
    en: 'Volume',
    aliases: ['볼륨', '거래대금', 'Vol'],
    category: '거래량',
    desc: '각 봉에서 체결된 총 거래량을 막대로 표시해 추세 신뢰도를 검증합니다.',
    source: SRC_OAC,
  },
  obv: {
    ko: '거래량 균형 (OBV)',
    en: 'On-Balance Volume (OBV)',
    aliases: ['누적거래량', 'OBV'],
    category: '거래량',
    desc: '상승 봉 거래량은 더하고 하락 봉 거래량은 빼서 매집·분산 흐름을 추적합니다.',
    source: SRC_OAC,
  },
  adl: {
    ko: '매집/분산선 (A/D)',
    en: 'Accumulation/Distribution',
    aliases: ['매집분산', 'ADL', 'ADLine'],
    category: '거래량',
    desc: '봉 내 종가 위치와 거래량을 곱해 누적 자금 유입(매집)과 유출(분산)을 나타냅니다.',
    source: SRC_OAC,
  },
  'chaikin-money-flow': {
    ko: '차이킨 자금흐름 (CMF)',
    en: 'Chaikin Money Flow (CMF)',
    aliases: ['차이킨머니플로우', 'CMF'],
    category: '거래량',
    desc: '일정 기간 매집·분산 거래량 비율을 0선 기준으로 표시해 매수·매도 압력을 측정합니다.',
    source: SRC_OAC,
  },
  'chaikin-mf': {
    ko: '차이킨 자금흐름 (CMF)',
    en: 'Chaikin Money Flow (CMF)',
    aliases: ['차이킨머니플로우', 'CMF'],
    category: '거래량',
    desc: '지정 기간 동안 거래량 가중 매집·분산 압력을 -1~+1 범위로 계산합니다.',
    source: SRC_LWC,
  },
  'chaikin-oscillator': {
    ko: '차이킨 오실레이터',
    en: 'Chaikin Oscillator',
    aliases: ['차이킨오실레이터', 'CO'],
    category: '거래량',
    desc: '매집/분산선(A/D)의 3봉·10봉 EMA 차이로 자금 흐름의 가속·반전을 포착합니다.',
    source: SRC_OAC,
  },
  'ease-of-movement': {
    ko: '가격 이동 용이성 (EOM)',
    en: 'Ease of Movement (EOM)',
    aliases: ['이동용이성', 'EMV', 'EOM'],
    category: '거래량',
    desc: '가격 변동폭과 거래량의 관계를 측정해 적은 거래량으로 쉽게 움직이는 추세를 식별합니다.',
    source: SRC_OAC,
  },
  'elder-force-index': {
    ko: '엘더 강도 지수 (EFI)',
    en: 'Elder Force Index (EFI)',
    aliases: ['포스인덱스', '강도지수', 'EFI'],
    category: '거래량',
    desc: '가격 변화량과 거래량을 곱해 추세에 실린 실제 매수·매도 힘을 측정합니다.',
    source: SRC_OAC,
  },
  'net-volume': {
    ko: '순거래량',
    en: 'Net Volume',
    aliases: ['순매수거래량', 'NetVol'],
    category: '거래량',
    desc: '상승 거래량과 하락 거래량의 순차이를 표시해 방향별 거래 우위를 확인합니다.',
    source: SRC_OAC,
  },
  'klinger-oscillator': {
    ko: '클링거 거래량 오실레이터 (KVO)',
    en: 'Klinger Oscillator (KVO)',
    aliases: ['클링거', 'KVO'],
    category: '거래량',
    desc: '장기 자금 흐름 추세와 단기 거래량 변동을 동시에 포착하는 거래량 오실레이터입니다.',
    source: SRC_OAC,
  },
  nvi: {
    ko: '음의 거래량 지수 (NVI)',
    en: 'Negative Volume Index (NVI)',
    aliases: ['스마트머니', 'NVI'],
    category: '거래량',
    desc: '전일보다 거래량이 감소한 날의 가격 변화만 누적해 기관(스마트머니) 흐름을 추적합니다.',
    source: SRC_OAC,
  },
  pvi: {
    ko: '양의 거래량 지수 (PVI)',
    en: 'Positive Volume Index (PVI)',
    aliases: ['대중수급', 'PVI'],
    category: '거래량',
    desc: '전일보다 거래량이 증가한 날의 가격 변화를 누적해 활발한 시장 참여 흐름을 추적합니다.',
    source: SRC_OAC,
  },
  pvt: {
    ko: '가격 거래량 추세 (PVT)',
    en: 'Price Volume Trend (PVT)',
    aliases: ['가격거래량추세', 'PVT'],
    category: '거래량',
    desc: '가격 등락률에 거래량을 곱해 누적하며 OBV보다 가격 변동폭을 정교하게 반영합니다.',
    source: SRC_OAC,
  },
  pvo: {
    ko: '백분율 거래량 오실레이터 (PVO)',
    en: 'Percentage Volume Oscillator (PVO)',
    aliases: ['거래량MACD', 'PVO'],
    category: '거래량',
    desc: '거래량의 단기·장기 EMA 차이를 백분율로 계산해 거래량 급증·감소 모멘텀을 봅니다.',
    source: SRC_OAC,
  },
  'open-interest': {
    ko: '미결제약정 (OI)',
    en: 'Open Interest (OI)',
    aliases: ['미결제', '선물OI', 'OI'],
    category: '거래량',
    desc: '선물·파생상품의 미청산 계약 총량을 표시해 신규 자금 유입 여부를 파악합니다.',
    source: SRC_OAC,
  },
  'open-interest-change': {
    ko: '미결제약정 변화',
    en: 'Open Interest Change',
    aliases: ['OI변화', '미결제증감'],
    category: '거래량',
    desc: '봉별 미결제약정 증감을 막대로 나타내 포지션 구축과 청산 시점을 확인합니다.',
    source: SRC_OAC,
  },
  'open-interest-buildup': {
    ko: '미결제약정 포지션 구축',
    en: 'Open Interest Buildup',
    aliases: ['OI빌드업', '롱빌드업', '숏커버링'],
    category: '거래량',
    desc: '가격과 미결제약정 변화를 조합해 롱/숏 구축 및 숏커버링 국면을 분류합니다.',
    source: SRC_OAC,
  },

  // === Community Indicators (vendor/lwc-indicators) ===
  'squeeze-momentum': {
    ko: '스퀴즈 모멘텀',
    en: 'Squeeze Momentum [LazyBear]',
    aliases: ['스퀴즈모멘텀', '스퀴즈', 'SQZMOM', 'TTM', 'LazyBear'],
    category: '모멘텀',
    desc: '볼린저·켈트너 스퀴즈 상태와 선형회귀 모멘텀을 결합해 변동성 폭발 방향을 포착합니다.',
    source: SRC_LWC,
  },
  'ut-bot': {
    ko: 'UT 봇 시그널',
    en: 'UT Bot Alerts',
    aliases: ['UT봇', 'UTBot', 'UT Bot', '트레일링', '매수매도신호'],
    category: '추세',
    desc: 'ATR 트레일링 스톱 돌파를 기반으로 차트 위에 매수·매도 추세 전환 신호를 표시합니다.',
    source: SRC_LWC,
  },
  'qqe-mod': {
    ko: 'QQE MOD 오실레이터',
    en: 'QQE MOD',
    aliases: ['QQE', 'QQEM', 'QQE모드', '정량적추정'],
    category: '모멘텀',
    desc: '이중 평활 RSI와 볼린저 필터를 결합해 추세 모멘텀과 과열 구간을 히스토그램으로 보여줍니다.',
    source: SRC_LWC,
  },
  'nadaraya-watson-envelope': {
    ko: '나다라야-왓슨 엔벨로프',
    en: 'Nadaraya-Watson Envelope [LuxAlgo]',
    aliases: ['나다라야', '왓슨', '엔벨로프', '가우시안회귀', 'LuxAlgo', 'NWE'],
    category: '변동성',
    desc: '가우시안 커널 회귀 추정선과 MAE 상·하단 엔벨로프로 평균 회귀 반전 지점을 탐색합니다.',
    source: SRC_LWC,
  },
});

const CHOSEONG_LIST = [
  'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ',
  'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
];

/**
 * Extract Korean initial consonants (초성) for fast Korean search (e.g. '볼린저' -> 'ㅂㄹㅈ').
 */
export function extractChoseong(text) {
  let out = '';
  const str = String(text || '');
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      out += CHOSEONG_LIST[Math.floor((code - 0xac00) / 588)];
    } else if (code !== 32) {
      out += str[i].toLowerCase();
    }
  }
  return out;
}

export function normalizeCategoryKo(rawCategory) {
  const key = String(rawCategory || '').trim();
  if (!key) return '기타';
  return CATEGORY_KO_MAP[key] || CATEGORY_KO_MAP[key.toLowerCase()] || '기타';
}

/**
 * Resolve bilingual metadata for any indicator ID (built-in, custom, or lwc catalog).
 */
export function getIndicatorI18n(id, fallbackName = '', fallbackCategory = '', sourceHint = '') {
  const key = String(id || '').trim();
  const entry = INDICATOR_I18N_MAP[key] || INDICATOR_I18N_MAP[key.toLowerCase()];
  if (entry) {
    return {
      id: key,
      ko: entry.ko,
      en: entry.en || String(fallbackName || key),
      aliases: entry.aliases || [],
      category: entry.category || normalizeCategoryKo(fallbackCategory),
      desc: entry.desc,
      source: sourceHint || entry.source || SRC_OAC,
    };
  }
  const cleanFallback = String(fallbackName || key);
  return {
    id: key,
    ko: cleanFallback,
    en: cleanFallback,
    aliases: [],
    category: normalizeCategoryKo(fallbackCategory),
    desc: cleanFallback ? `${cleanFallback} 기술적 분석 지표입니다.` : '기술적 분석 지표입니다.',
    source: sourceHint || SRC_OAC,
  };
}

/**
 * Returns bilingual display parts and combined label.
 */
export function formatBilingualIndicatorName(id, fallbackName = '') {
  const meta = getIndicatorI18n(id, fallbackName);
  const ko = meta.ko;
  const en = meta.en;
  if (!ko || ko === en) {
    return { ko: en, en: '', display: en };
  }
  return {
    ko,
    en,
    display: `${ko} (${en})`,
  };
}

function normalizeSearchToken(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_/().[\]]+/g, '');
}

/**
 * Matches a search query against Korean name, English name, ID, aliases,
 * category, description, and Korean Choseong initials.
 */
function escapeSearchRegex(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function scoreIndicatorSearch(meta, query, extraTexts = []) {
  const raw = String(query || '').trim();
  if (!raw) return 1;
  const qLower = raw.toLowerCase();
  const qNorm = normalizeSearchToken(raw);
  const tokens = qLower.split(/\s+/).filter(Boolean);

  const idStr = String(meta?.id || '').trim();
  const koStr = String(meta?.ko || '').trim();
  const enStr = String(meta?.en || '').trim();
  const rawNameStr = String(extraTexts?.[0] || '').trim();
  const aliases = Array.isArray(meta?.aliases) ? meta.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [];
  const otherExtra = Array.isArray(extraTexts) ? extraTexts.slice(1).filter(Boolean) : [];

  const idLower = idStr.toLowerCase();
  const idNorm = normalizeSearchToken(idStr);
  const koLower = koStr.toLowerCase();
  const koNorm = normalizeSearchToken(koStr);
  const enLower = enStr.toLowerCase();
  const enNorm = normalizeSearchToken(enStr);
  const rawNameLower = rawNameStr.toLowerCase();
  const rawNameNorm = normalizeSearchToken(rawNameStr);

  // 1. Exact match on id
  if ((idLower && idLower === qLower) || (qNorm && idNorm && idNorm === qNorm)) {
    return 1000;
  }
  // 2. Exact match on en / ko / rawName
  if (
    (enLower && enLower === qLower) ||
    (koLower && koLower === qLower) ||
    (rawNameLower && rawNameLower === qLower) ||
    (qNorm && ((enNorm && enNorm === qNorm) || (koNorm && koNorm === qNorm) || (rawNameNorm && rawNameNorm === qNorm)))
  ) {
    return 950;
  }
  // 3. Exact match on alias
  for (const alias of aliases) {
    const aLower = alias.toLowerCase();
    const aNorm = normalizeSearchToken(alias);
    if (aLower === qLower || (qNorm && aNorm && aNorm === qNorm)) {
      return 900;
    }
  }

  // 4. Parenthesized exact acronym in en / ko / rawName (e.g. "Relative Strength Index (RSI)")
  const parenRe = new RegExp(`\\(${escapeSearchRegex(qLower)}\\)`, 'i');
  if (parenRe.test(enStr) || parenRe.test(koStr) || parenRe.test(rawNameStr)) {
    return 850;
  }

  // 5. Prefix match on id
  if ((idLower && idLower.startsWith(qLower)) || (qNorm && idNorm && idNorm.startsWith(qNorm))) {
    return 750;
  }
  // 6. Prefix match on en / ko / rawName
  if (
    (enLower && enLower.startsWith(qLower)) ||
    (koLower && koLower.startsWith(qLower)) ||
    (rawNameLower && rawNameLower.startsWith(qLower)) ||
    (qNorm && ((enNorm && enNorm.startsWith(qNorm)) || (koNorm && koNorm.startsWith(qNorm)) || (rawNameNorm && rawNameNorm.startsWith(qNorm))))
  ) {
    return 700;
  }
  // 7. Prefix match on alias
  for (const alias of aliases) {
    const aLower = alias.toLowerCase();
    const aNorm = normalizeSearchToken(alias);
    if (aLower.startsWith(qLower) || (qNorm && aNorm && aNorm.startsWith(qNorm))) {
      return 650;
    }
  }

  // 8. Word-boundary match in id / en / ko / rawName / aliases
  const wordRe = new RegExp(`(?:^|[\\s\\-_/(])${escapeSearchRegex(qLower)}(?:$|[\\s\\-_/)])`, 'i');
  const primaryList = [idStr, enStr, koStr, rawNameStr, ...aliases].filter(Boolean);
  if (primaryList.some((s) => wordRe.test(s))) {
    return 550;
  }

  // 9. Substring match in primary fields
  const primaryLower = primaryList.join(' ').toLowerCase();
  const primaryNorm = primaryList.map(normalizeSearchToken).join(' ');
  if (tokens.every((tok) => primaryLower.includes(tok)) || (qNorm && primaryNorm.includes(qNorm))) {
    return 400;
  }

  // 10. Choseong match on ko / aliases
  const joinedChoseong = [koStr, ...aliases].map(extractChoseong).join(' ');
  if (qNorm && joinedChoseong.includes(qNorm)) {
    return 300;
  }

  // 11. Match across all fields including category / description
  const allFields = [
    idStr,
    koStr,
    enStr,
    meta?.category,
    meta?.desc,
    ...aliases,
    rawNameStr,
    ...otherExtra,
  ].filter(Boolean);
  const joinedLower = allFields.join(' ').toLowerCase();
  const joinedNorm = allFields.map(normalizeSearchToken).join(' ');
  if (tokens.every((tok) => joinedLower.includes(tok)) || (qNorm && joinedNorm.includes(qNorm))) {
    return 100;
  }

  return 0;
}

export function matchesIndicatorSearch(meta, query, extraTexts = []) {
  const raw = String(query || '').trim();
  if (!raw) return true;
  const qLower = raw.toLowerCase();
  const qNorm = normalizeSearchToken(raw);
  const tokens = qLower.split(/\s+/).filter(Boolean);

  const fields = [
    meta.id,
    meta.ko,
    meta.en,
    meta.category,
    meta.desc,
    ...(meta.aliases || []),
    ...extraTexts,
  ].filter(Boolean);

  const joinedLower = fields.join(' ').toLowerCase();
  const joinedNorm = fields.map(normalizeSearchToken).join(' ');
  const joinedChoseong = [meta.ko, ...(meta.aliases || [])].map(extractChoseong).join(' ');

  if (tokens.every((tok) => joinedLower.includes(tok))) return true;
  if (qNorm && joinedNorm.includes(qNorm)) return true;
  if (qNorm && joinedChoseong.includes(qNorm)) return true;
  return false;
}

function resolveStorage(customStorage) {
  if (customStorage && typeof customStorage.getItem === 'function') {
    return customStorage;
  }
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return null;
}

export function readFavoriteIndicatorIds(storageKey = INDICATOR_FAVORITES_STORAGE_KEY, customStorage) {
  const store = resolveStorage(customStorage);
  if (!store) return new Set();
  try {
    const raw = store.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item) => typeof item === 'string' && item.trim().length > 0));
  } catch {
    return new Set();
  }
}

export function writeFavoriteIndicatorIds(favSet, storageKey = INDICATOR_FAVORITES_STORAGE_KEY, customStorage) {
  const store = resolveStorage(customStorage);
  if (!store || typeof store.setItem !== 'function') return false;
  try {
    store.setItem(storageKey, JSON.stringify(Array.from(favSet)));
    return true;
  } catch {
    return false;
  }
}

export function toggleFavoriteIndicatorId(id, favSet, storageKey = INDICATOR_FAVORITES_STORAGE_KEY, customStorage) {
  const key = String(id || '').trim();
  if (!key) return false;
  let isFav;
  if (favSet.has(key)) {
    favSet.delete(key);
    isFav = false;
  } else {
    favSet.add(key);
    isFav = true;
  }
  writeFavoriteIndicatorIds(favSet, storageKey, customStorage);
  return isFav;
}
