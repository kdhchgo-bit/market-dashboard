import { all as allDrawings, isDeleted, register, remove } from '../drawing/registry.mjs';
function freePosition(position, force_overlay, keep) {
    for (const old of allDrawings('table')){
        if (old !== keep && old.position === position && (old.force_overlay ?? false) === force_overlay) remove('table', old);
    }
}
export function new_table(position, columns, rows, bgcolor, frame_color, frame_width, border_color, border_width, force_overlay) {
    freePosition(position, force_overlay ?? false);
    return register('table', {
        position,
        columns,
        rows,
        bgcolor,
        frame_color,
        frame_width,
        border_color,
        border_width,
        force_overlay: force_overlay ?? false,
        cells: new Map(),
        merges: []
    });
}
function checkCell(caller, id, column, row) {
    if (!(column >= 0 && column < id.columns && row >= 0 && row < id.rows)) {
        throw new RangeError(`${caller}: column ${column}, row ${row} is outside the table (${id.columns} columns, ${id.rows} rows).`);
    }
}
const key = (column, row)=>`${column},${row}`;
function cellOf(caller, id, column, row) {
    checkCell(caller, id, column, row);
    const cells = id.cells ??= new Map();
    let cell = cells.get(key(column, row));
    if (!cell) cells.set(key(column, row), cell = {
        text: ''
    });
    return cell;
}
export function cell(table_id, column, row, text, width, height, text_color, text_halign, text_valign, text_size, bgcolor, tooltip, text_font_family, text_formatting) {
    if (isDeleted(table_id)) return;
    checkCell('table.cell()', table_id, column, row);
    (table_id.cells ??= new Map()).set(key(column, row), {
        text: text ?? '',
        width,
        height,
        text_color,
        text_halign,
        text_valign,
        text_size,
        bgcolor,
        tooltip,
        text_font_family,
        text_formatting
    });
}
function setCell(name, field) {
    return (table_id, column, row, value)=>{
        if (isDeleted(table_id)) return;
        cellOf(`table.${name}()`, table_id, column, row)[field] = value;
    };
}
export const cell_set_text = setCell('cell_set_text', 'text');
export const cell_set_width = setCell('cell_set_width', 'width');
export const cell_set_height = setCell('cell_set_height', 'height');
export const cell_set_text_color = setCell('cell_set_text_color', 'text_color');
export const cell_set_text_halign = setCell('cell_set_text_halign', 'text_halign');
export const cell_set_text_valign = setCell('cell_set_text_valign', 'text_valign');
export const cell_set_text_size = setCell('cell_set_text_size', 'text_size');
export const cell_set_bgcolor = setCell('cell_set_bgcolor', 'bgcolor');
export const cell_set_tooltip = setCell('cell_set_tooltip', 'tooltip');
export const cell_set_text_font_family = setCell('cell_set_text_font_family', 'text_font_family');
export const cell_set_text_formatting = setCell('cell_set_text_formatting', 'text_formatting');
export function merge_cells(table_id, start_column, start_row, end_column, end_row) {
    if (isDeleted(table_id)) return;
    checkCell('table.merge_cells()', table_id, start_column, start_row);
    checkCell('table.merge_cells()', table_id, end_column, end_row);
    if (end_column < start_column || end_row < start_row) {
        throw new RangeError('table.merge_cells(): the end cell is before the start cell.');
    }
    const merges = table_id.merges ??= [];
    if (!merges.some((m)=>m.start_column === start_column && m.start_row === start_row && m.end_column === end_column && m.end_row === end_row)) {
        merges.push({
            start_column,
            start_row,
            end_column,
            end_row
        });
    }
}
export function clear(table_id, start_column, start_row, end_column = start_column, end_row = start_row) {
    if (isDeleted(table_id)) return;
    checkCell('table.clear()', table_id, start_column, start_row);
    checkCell('table.clear()', table_id, end_column, end_row);
    const inside = (column, row)=>column >= start_column && column <= end_column && row >= start_row && row <= end_row;
    for(let column = start_column; column <= end_column; column++){
        for(let row = start_row; row <= end_row; row++)table_id.cells?.delete(key(column, row));
    }
    if (table_id.merges) table_id.merges = table_id.merges.filter((m)=>!inside(m.start_column, m.start_row));
}
function setTable(field) {
    return (table_id, value)=>{
        if (isDeleted(table_id)) return;
        table_id[field] = value;
    };
}
export function set_position(table_id, position) {
    if (isDeleted(table_id)) return;
    freePosition(position, table_id.force_overlay ?? false, table_id);
    table_id.position = position;
}
export const set_bgcolor = setTable('bgcolor');
export const set_frame_color = setTable('frame_color');
export const set_frame_width = setTable('frame_width');
export const set_border_color = setTable('border_color');
export const set_border_width = setTable('border_width');
export function delete_table(table_id) {
    remove('table', table_id);
}
export function all() {
    return allDrawings('table');
}
export { new_table as new };
export { delete_table as delete };
