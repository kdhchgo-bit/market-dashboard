function inputValue(id, inputs, configs) {
    const value = inputs[id];
    if (value !== undefined) return value;
    return configs?.find((c)=>c.id === id)?.defval;
}
function holds(condition, inputs, configs) {
    if (typeof condition === 'string') return inputValue(condition, inputs, configs) === true;
    if ('not' in condition) return !holds(condition.not, inputs, configs);
    if ('any' in condition) return condition.any.some((c)=>holds(c, inputs, configs));
    if ('all' in condition) return condition.all.every((c)=>holds(c, inputs, configs));
    const value = inputValue(condition.input, inputs, configs);
    if (!('eq' in condition) && !('ne' in condition)) return value === true;
    return (!('eq' in condition) || value === condition.eq) && (!('ne' in condition) || value !== condition.ne);
}
export function isInputActive(config, inputs = {}, configs) {
    const { active } = config;
    if (active === undefined) return true;
    if (typeof active === 'boolean') return active;
    return holds(active, inputs, configs);
}
