export class SimpleInputAdapter {
    inputs = new Map();
    changeCallbacks = [];
    registerInput(config) {
        if (!this.inputs.has(config.id)) {
            this.inputs.set(config.id, {
                config,
                value: config.defval
            });
        }
        return this.inputs.get(config.id).value;
    }
    getValue(id) {
        return this.inputs.get(id)?.value;
    }
    setValue(id, value) {
        const input = this.inputs.get(id);
        if (!input) {
            return;
        }
        const { config } = input;
        let validatedValue = value;
        if ((config.type === 'int' || config.type === 'float' || config.type === 'price') && typeof value === 'number') {
            if (config.min !== undefined && value < config.min) {
                validatedValue = config.min;
            }
            if (config.max !== undefined && value > config.max) {
                validatedValue = config.max;
            }
            if (config.type === 'int') {
                validatedValue = Math.floor(validatedValue);
            }
        }
        if ((config.type === 'string' || config.type === 'timeframe' || config.type === 'session' || config.type === 'symbol') && config.options && typeof value === 'string') {
            if (!config.options.includes(value)) {
                return;
            }
        }
        if (config.type === 'source' && config.options && typeof value === 'string') {
            if (!config.options.includes(value)) {
                return;
            }
        }
        input.value = validatedValue;
        this.changeCallbacks.forEach((cb)=>cb(id, validatedValue));
    }
    onInputChange(callback) {
        this.changeCallbacks.push(callback);
    }
    getAllInputs() {
        return new Map(this.inputs);
    }
    clear() {
        this.inputs.clear();
        this.changeCallbacks = [];
    }
    removeChangeCallback(callback) {
        const index = this.changeCallbacks.indexOf(callback);
        if (index !== -1) {
            this.changeCallbacks.splice(index, 1);
        }
    }
}
