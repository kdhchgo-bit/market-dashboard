export function indicator(metadata, setup) {
    const normalizedMetadata = {
        title: metadata.title,
        shortTitle: metadata.shortTitle ?? metadata.title,
        overlay: metadata.overlay ?? false,
        format: metadata.format ?? 'price',
        precision: metadata.precision ?? 2
    };
    return class {
        metadata = normalizedMetadata;
        inputDefinitions = [];
        inputValues = {};
        paneIndex = 0;
        constructor(){
            this.paneIndex = normalizedMetadata.overlay ? 0 : 1;
        }
        getPaneIndex() {
            return this.paneIndex;
        }
        isOverlay() {
            return normalizedMetadata.overlay ?? false;
        }
        getInputs() {
            return [
                ...this.inputDefinitions
            ];
        }
        updateInputs(inputs) {
            this.inputValues = {
                ...this.inputValues,
                ...inputs
            };
        }
        getInputValues() {
            return {
                ...this.inputValues
            };
        }
        calculate(data) {
            const ctx = this.createContext(data);
            setup(ctx);
        }
        createContext(data) {
            return {
                data,
                open: data.map((d)=>d.open),
                high: data.map((d)=>d.high),
                low: data.map((d)=>d.low),
                close: data.map((d)=>d.close),
                volume: data.map((d)=>d.volume ?? 0),
                time: data.map((d)=>d.time),
                paneIndex: this.paneIndex
            };
        }
    };
}
