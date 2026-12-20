export function plot(values, times, options = {}) {
    const result = [];
    const offset = options.offset ?? 0;
    for(let i = 0; i < values.length; i++){
        const value = values[i];
        const timeIndex = i + offset;
        if (value === null || value === undefined || Number.isNaN(value)) {
            continue;
        }
        if (timeIndex < 0 || timeIndex >= times.length) {
            continue;
        }
        const time = times[timeIndex];
        if (time !== undefined) {
            result.push({
                time,
                value
            });
        }
    }
    return result;
}
export function createPlot(id, values, times, options = {}) {
    return {
        id,
        data: plot(values, times, options),
        options
    };
}
