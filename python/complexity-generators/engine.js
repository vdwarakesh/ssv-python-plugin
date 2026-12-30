/**
 * FILE: complexity-generators/engine.js
 * PURPOSE:
 *   Standalone parameter generator engine & lightweight DOM harness.
 *   Re-exports shared RNG/serialization utilities from rng.js and delegates
 *   dependency resolution & execution to resolver.js.
 */

export { createRNG, pyTuple, toPython, genResult, toPlainPayload } from './rng.js';
import { toPython } from './rng.js';
import {
  getDefaultConfigForPlugin,
  inspectArgs,
  executeArgs,
} from './resolver.js';

export class ParamEngine {
  constructor() {
    this.plugins = new Map();
    this.globals = { n: { value: 6, min: 1, max: 50 } };
    this.args = [];
    this.nextArgId = 1;
    this.seed = 42;
  }

  register(...plugins) {
    for (const p of plugins) this.plugins.set(p.id, p);
  }

  addGlobal(name, value = 5, min = 1, max = 50) {
    const clean = name.trim();
    if (!clean || this.globals[clean]) return false;
    this.globals[clean] = { value: Number(value), min: Number(min), max: Number(max) };
    return true;
  }

  removeGlobal(name) {
    if (Object.keys(this.globals).length <= 1) return;
    delete this.globals[name];
    const fallback = Object.keys(this.globals)[0];
    for (const arg of this.args) {
      for (const [k, val] of Object.entries(arg.config)) {
        if (val && typeof val === 'object' && val.ref === name) val.ref = fallback;
        if (val && typeof val === 'object' && val.__varRef === name) arg.config[k] = { __varRef: fallback };
      }
    }
  }

  addArg(pluginId, argName = null) {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) throw new Error(`Plugin "${pluginId}" not found`);
    const config = getDefaultConfigForPlugin(plugin, this.globals);
    this.args.push({
      id: `arg_${this.nextArgId++}`,
      name: argName || `arg${this.args.length + 1}`,
      pluginId,
      config,
    });
  }

  removeArg(id) {
    this.args = this.args.filter((a) => String(a.id) !== String(id));
    for (const a of this.args) {
      if (a.binding && String(a.binding.sourceArgId) === String(id)) delete a.binding;
      if (a.relation && String(a.relation.sourceArgId) === String(id)) delete a.relation;
    }
  }

  generateAll() {
    const { entries } = executeArgs({
      args: this.args,
      plugins: this.plugins,
      globals: this.globals,
      seed: this.seed,
    });
    return entries.map((e) => ({
      name: e.name,
      python: toPython(e.value),
      raw: e.value,
      meta: e.meta,
    }));
  }

  mount(rootEl) {
    this.rootEl = rootEl;
    this.render();
  }

  render() {
    const root = this.rootEl;
    root.innerHTML = '';

    // 1. Seed Controls
    const seedBox = document.createElement('fieldset');
    seedBox.innerHTML = `<legend>Seeded RNG</legend>`;
    const seedInp = document.createElement('input');
    seedInp.type = 'number';
    seedInp.value = this.seed;
    seedInp.oninput = () => {
      this.seed = Number(seedInp.value);
      this.updateOutput();
    };
    const randSeedBtn = document.createElement('button');
    randSeedBtn.textContent = 'Randomize Seed';
    randSeedBtn.onclick = () => {
      this.seed = Math.floor(Math.random() * 1e9);
      seedInp.value = this.seed;
      this.updateOutput();
    };
    seedBox.append('Seed: ', seedInp, ' ', randSeedBtn);
    root.append(seedBox);

    // 2. Dynamic Global Sliders
    const gSection = document.createElement('fieldset');
    gSection.innerHTML = `<legend>Global Variables</legend>`;

    for (const [key, g] of Object.entries(this.globals)) {
      const row = document.createElement('div');
      const label = document.createElement('label');
      label.textContent = `${key} = ${g.value} `;
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = g.min;
      slider.max = g.max;
      slider.value = g.value;
      slider.oninput = () => {
        g.value = Number(slider.value);
        label.textContent = `${key} = ${g.value} `;
        this.updateOutput();
      };
      const delBtn = document.createElement('button');
      delBtn.textContent = 'x';
      delBtn.onclick = () => {
        this.removeGlobal(key);
        this.render();
      };
      row.append(label, slider, ' ', delBtn);
      gSection.append(row);
    }

    const addG = document.createElement('div');
    const gName = document.createElement('input');
    gName.placeholder = 'var name (e.g. k)';
    gName.size = 12;
    const gMin = document.createElement('input');
    gMin.type = 'number';
    gMin.value = 1;
    gMin.style.width = '50px';
    const gMax = document.createElement('input');
    gMax.type = 'number';
    gMax.value = 50;
    gMax.style.width = '50px';
    const gBtn = document.createElement('button');
    gBtn.textContent = '+ Add Global';
    gBtn.onclick = () => {
      if (this.addGlobal(gName.value, gMin.value, gMin.value, gMax.value)) this.render();
    };
    addG.append('New: ', gName, ' min:', gMin, ' max:', gMax, ' ', gBtn);
    gSection.append(addG);
    root.append(gSection);

    // 3. Add Argument Bar
    const addBar = document.createElement('div');
    const select = document.createElement('select');
    for (const p of this.plugins.values()) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      select.append(opt);
    }
    const addBtn = document.createElement('button');
    addBtn.textContent = '+ Add Argument';
    addBtn.onclick = () => {
      this.addArg(select.value);
      this.render();
    };
    addBar.append(select, ' ', addBtn);
    root.append(addBar);

    // 4. Argument Configs (with reactive bindings & conditional fields)
    const inspections = inspectArgs(this.args, this.plugins, this.globals);
    for (const info of inspections) {
      const { arg, plugin, visibleFields, availableBindings, activeBinding } = info;
      const box = document.createElement('fieldset');
      const legend = document.createElement('legend');
      const nameInp = document.createElement('input');
      nameInp.value = arg.name;
      nameInp.size = 10;
      nameInp.oninput = () => {
        arg.name = nameInp.value;
        this.updateOutput();
      };
      legend.append(nameInp, ` (${plugin.name}: ${info.formatHint}) `);
      const delBtn = document.createElement('button');
      delBtn.textContent = 'Remove';
      delBtn.onclick = () => {
        this.removeArg(arg.id);
        this.render();
      };
      legend.append(delBtn);
      box.append(legend);

      if (availableBindings.length > 0) {
        const relRow = document.createElement('div');
        relRow.append('Dependency: ');
        const relSel = document.createElement('select');
        const noneOpt = document.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = 'Independent';
        relSel.append(noneOpt);
        for (const b of availableBindings) {
          const o = document.createElement('option');
          o.value = b.key;
          o.textContent = b.label;
          if (activeBinding && activeBinding.key === b.key) o.selected = true;
          relSel.append(o);
        }
        relSel.onchange = () => {
          delete arg.relation;
          if (!relSel.value) delete arg.binding;
          else {
            const chosen = availableBindings.find((b) => b.key === relSel.value);
            if (chosen) {
              arg.binding = {
                sourceArgId: chosen.sourceArgId,
                exportId: chosen.exportId,
                adapterId: chosen.adapterId,
                options: {},
              };
            }
          }
          this.render();
        };
        relRow.append(relSel);
        box.append(relRow);
      }

      for (const field of visibleFields) {
        box.append(this._renderField(arg, field, info.availableSizeRefs));
      }
      root.append(box);
    }

    // 5. Python Output
    const outBox = document.createElement('fieldset');
    outBox.innerHTML = `<legend>Generated Python Parameters</legend>`;
    this.outputPre = document.createElement('pre');
    outBox.append(this.outputPre);
    root.append(outBox);

    this.updateOutput();
  }

  _renderField(arg, field, availableSizeRefs = []) {
    const row = document.createElement('div');
    row.append(`${field.label}: `);
    const val = arg.config[field.key];

    if (field.type === 'bound') {
      const modeSel = document.createElement('select');
      const modes = ['exact', 'max', 'fixed', ...(availableSizeRefs.length ? ['arg'] : [])];
      for (const m of modes) {
        const o = document.createElement('option');
        o.value = m;
        o.textContent = m === 'arg' ? 'From Param' : m;
        if (val.mode === m) o.selected = true;
        modeSel.append(o);
      }
      const refSel = document.createElement('select');
      for (const gKey of Object.keys(this.globals)) {
        const o = document.createElement('option');
        o.value = gKey;
        o.textContent = gKey;
        if (val.ref === gKey) o.selected = true;
        refSel.append(o);
      }
      const argRefSel = document.createElement('select');
      for (const sr of availableSizeRefs) {
        const o = document.createElement('option');
        o.value = sr.ref;
        o.textContent = sr.label;
        if (val.argRef === sr.ref) o.selected = true;
        argRefSel.append(o);
      }
      const fixedInp = document.createElement('input');
      fixedInp.type = 'number';
      fixedInp.value = val.fixed;
      fixedInp.style.width = '60px';

      const syncVis = () => {
        fixedInp.style.display = val.mode === 'fixed' ? 'inline' : 'none';
        refSel.style.display = val.mode === 'exact' || val.mode === 'max' ? 'inline' : 'none';
        argRefSel.style.display = val.mode === 'arg' ? 'inline' : 'none';
      };
      syncVis();

      modeSel.onchange = () => {
        val.mode = modeSel.value;
        if (val.mode === 'arg' && !val.argRef && availableSizeRefs[0]) {
          val.argRef = availableSizeRefs[0].ref;
          val.modifier = val.modifier || 'exact';
        }
        syncVis();
        this.updateOutput();
      };
      refSel.onchange = () => {
        val.ref = refSel.value;
        this.updateOutput();
      };
      argRefSel.onchange = () => {
        val.argRef = argRefSel.value;
        this.updateOutput();
      };
      fixedInp.oninput = () => {
        val.fixed = Number(fixedInp.value);
        this.updateOutput();
      };
      row.append(modeSel, ' ', refSel, argRefSel, fixedInp);
    } else if (field.type === 'boolean') {
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = val;
      chk.onchange = () => {
        arg.config[field.key] = chk.checked;
        this.render();
      };
      row.append(chk);
    } else if (field.type === 'number') {
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.value = val;
      inp.style.width = '70px';
      if (field.min !== undefined) inp.min = field.min;
      if (field.max !== undefined) inp.max = field.max;
      if (field.step !== undefined) inp.step = field.step;
      inp.oninput = () => {
        arg.config[field.key] = Number(inp.value);
        this.updateOutput();
      };
      row.append(inp);
    } else if (field.type === 'text') {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.value = val;
      inp.oninput = () => {
        arg.config[field.key] = inp.value;
        this.updateOutput();
      };
      row.append(inp);
    } else if (field.type === 'select') {
      const sel = document.createElement('select');
      for (const opt of field.options) {
        const o = document.createElement('option');
        o.value = opt;
        o.textContent = opt;
        if (val === opt) o.selected = true;
        sel.append(o);
      }
      sel.onchange = () => {
        arg.config[field.key] = sel.value;
        this.render();
      };
      row.append(sel);
    }
    return row;
  }

  updateOutput() {
    const results = this.generateAll();
    const lines = results.map((r) => `${r.name} = ${r.python}`);
    const call = `solve(${results.map((r) => r.name).join(', ')})`;
    this.outputPre.textContent = `# seed = ${this.seed}\n${lines.join('\n')}\n\n${call}`;
  }
}
