import sys
import builtins
import json
import inspect
import traceback
import ast
import dis
import math
import time
from collections import deque
from collections.abc import (
    Mapping,
    MutableMapping,
    Sequence,
    MutableSequence,
    Set as AbstractSet,
    MutableSet,
)

_trace_steps = []
_error_info = None
_step_count = 0
_pending_steps = {}
_stdout_buffer = []
_stdout_emitted_idx = 0
_last_executed_line = None
_entry_frame = None
_unwinding_frames = set()
_suspended_gen_frames = set()
_exhausted_loop_vars_by_frame = {}
_yield_offsets_cache = {}
_code_lines = []
_line_occurrences = {}
_loop_targets = {}
_assign_targets = {}
_while_lines = set()
_frame_uid_map = {}
_next_frame_uid = 0
_first_param = 'data'
_visual_model = None
_user_inputs = deque()
_user_choices = []
_mutations_by_step = {}
_mutation_warnings = []
_model_meta = {}
_patched_originals = []
_return_val = None
_count_only = bool(globals().get('_count_only', False))
_start_time = time.perf_counter()

_IGNORED_CODE_NAMES = frozenset({
    '<lambda>',
    '<genexpr>',
    '<listcomp>',
    '<dictcomp>',
    '<setcomp>',
})


class _StepLimitExceeded(BaseException):
    def __init__(self, message, line=None):
        super().__init__(message)
        self.line = line


class _WaitForUserChoice(BaseException):
    def __init__(self, interaction):
        # Stop tracing immediately so unwinding does not emit fake events
        sys.settrace(None)
        self.interaction = interaction


def _load_json_global(var_name, default):
    raw = globals().get(var_name, None)
    if raw is None:
        return default
    if isinstance(raw, (dict, list)):
        return raw
    text = str(raw).strip()
    if not text:
        return default
    return json.loads(text)


class _FallbackVisualModel:
    def __init__(self, payload):
        self.payload = payload

    def __len__(self):
        return len(self.payload) if hasattr(self.payload, '__len__') else 0

    def __getitem__(self, key):
        return self.payload[key]

    def __setitem__(self, key, value):
        self.payload[key] = value

    def __iter__(self):
        return iter(self.payload) if hasattr(self.payload, '__iter__') else iter(())

    def __contains__(self, item):
        try:
            return item in self.payload
        except TypeError:
            return False

    def __bool__(self):
        return bool(self.payload)

    def __getattr__(self, name):
        return getattr(self.payload, name)

    def on_step_start(self):
        pass

    def on_line_fallback(self, loop_var_vals, loc, is_while_line=False):
        pass

    def snapshot(self):
        return {}

    def on_return(self, arg):
        return self.snapshot()

    def finalize_steps(self, steps, is_paused_for_choice=False):
        pass


def _fallback_create_visual_model(payload):
    return _FallbackVisualModel(payload)


def _serialize(v, _seen=None):
    if v is None or isinstance(v, bool):
        return v
    tv = type(v)
    if tv is int:
        return v
    if tv is str:
        return v
    if tv is float:
        if math.isinf(v):
            return "∞" if v > 0 else "-∞"
        if math.isnan(v):
            return "NaN"
        return round(v, 4) if v != int(v) else int(v)

    if _seen is None:
        _seen = set()

    if hasattr(v, '__visual_serialize__') and callable(v.__visual_serialize__):
        obj_id = id(v)
        if obj_id in _seen:
            return "<cycle>"
        _seen.add(obj_id)
        try:
            return _serialize(v.__visual_serialize__(), _seen)
        finally:
            _seen.discard(obj_id)

    if isinstance(v, float):
        if math.isinf(v):
            return "∞" if v > 0 else "-∞"
        if math.isnan(v):
            return "NaN"
        return round(v, 4) if v != int(v) else int(v)
    if isinstance(v, int):
        return int(v)
    if isinstance(v, str):
        return str(v)

    if isinstance(v, (Sequence, AbstractSet)) and not isinstance(v, (str, bytes, bytearray, range, memoryview)):
        obj_id = id(v)
        if obj_id in _seen:
            return "<cycle>"
        _seen.add(obj_id)
        try:
            return [_serialize(x, _seen) for x in v]
        finally:
            _seen.discard(obj_id)

    if isinstance(v, Mapping):
        obj_id = id(v)
        if obj_id in _seen:
            return "<cycle>"
        _seen.add(obj_id)
        try:
            out = {}
            for k, val in v.items():
                sk = str(_serialize(k, _seen))
                out[sk] = _serialize(val, _seen)
            return out
        finally:
            _seen.discard(obj_id)

    try:
        return repr(v)
    except Exception:
        return str(type(v).__name__)


def _format_for_print(v):
    ser = _serialize(v)
    if isinstance(ser, (list, dict)):
        return json.dumps(ser, ensure_ascii=False)
    return str(ser)


def _consume_stdout_delta():
    global _stdout_emitted_idx
    if _stdout_emitted_idx >= len(_stdout_buffer):
        return ''
    delta = ''.join(_stdout_buffer[_stdout_emitted_idx:])
    _stdout_emitted_idx = len(_stdout_buffer)
    return delta


def _custom_print(*args, sep=' ', end='\n', file=None, flush=False):
    if _count_only and (file is None or file is sys.stdout or file is sys.stderr):
        return
    sep_str = ' ' if sep is None else str(sep)
    end_str = '\n' if end is None else str(end)
    text = sep_str.join(_format_for_print(a) for a in args) + end_str
    if file is not None and file is not sys.stdout:
        file.write(text)
        if flush and hasattr(file, 'flush'):
            file.flush()
        return
    _stdout_buffer.append(text)


def _custom_input(prompt=''):
    prompt_str = _format_for_print(prompt) if prompt is not None else ''
    if _user_inputs:
        val = str(_user_inputs.popleft())
        _stdout_buffer.append(f"{prompt_str}{val}\n")
        return val

    raise _WaitForUserChoice({
        'type': 'stdin_input',
        'prompt': prompt_str,
        'title': 'Input Required - input()',
        'reason': prompt_str if prompt_str else 'The algorithm is waiting for console input:'
    })


class _CustomStdout:
    def write(self, s):
        if _count_only:
            return len(s) if isinstance(s, str) else 0
        text = str(s)
        _stdout_buffer.append(text)
        return len(text)

    def flush(self):
        pass


class _CustomStdin:
    def __init__(self):
        self._buf = ''

    def readline(self, size=-1):
        if not self._buf:
            self._buf = _custom_input() + '\n'
        if size is None or size < 0:
            idx = self._buf.find('\n')
            if idx != -1:
                out = self._buf[:idx + 1]
                self._buf = self._buf[idx + 1:]
                return out
            out = self._buf
            self._buf = ''
            return out
        if size == 0:
            return ''
        idx = self._buf.find('\n')
        limit = min(size, idx + 1) if idx != -1 else size
        out = self._buf[:limit]
        self._buf = self._buf[limit:]
        return out

    def read(self, size=-1):
        if size is None or size < 0:
            chunks = []
            if self._buf:
                chunks.append(self._buf)
                self._buf = ''
            if _user_inputs:
                while _user_inputs:
                    val = str(_user_inputs.popleft())
                    _stdout_buffer.append(f"{val}\n")
                    chunks.append(f"{val}\n")
                return ''.join(chunks)
            if chunks:
                return ''.join(chunks)
            return _custom_input() + '\n'
        if size == 0:
            return ''
        while len(self._buf) < size:
            if _user_inputs:
                val = str(_user_inputs.popleft())
                _stdout_buffer.append(f"{val}\n")
                self._buf += f"{val}\n"
            elif self._buf:
                break
            else:
                self._buf += _custom_input() + '\n'
        out = self._buf[:size]
        self._buf = self._buf[size:]
        return out


def _is_tracked_frame(frame):
    return (
        frame is not None
        and frame.f_code.co_filename == '<algorithm>'
        and frame.f_code.co_name not in _IGNORED_CODE_NAMES
    )


def _is_generator_yield(frame):
    code = frame.f_code
    if not (code.co_flags & inspect.CO_GENERATOR):
        return False
    yield_offsets = _yield_offsets_cache.get(code)
    if yield_offsets is None:
        yield_offsets = frozenset(
            instr.offset
            for instr in dis.get_instructions(code)
            if instr.opname in ('YIELD_VALUE', 'YIELD_FROM')
        )
        _yield_offsets_cache[code] = yield_offsets
    return frame.f_lasti in yield_offsets


def _get_frame_param_names(frame):
    code = frame.f_code
    count = code.co_argcount + code.co_kwonlyargcount
    if code.co_flags & inspect.CO_VARARGS:
        count += 1
    if code.co_flags & inspect.CO_VARKEYWORDS:
        count += 1
    return set(code.co_varnames[:count])


def _get_frame_uid(frame):
    global _next_frame_uid
    if frame not in _frame_uid_map:
        _next_frame_uid += 1
        _frame_uid_map[frame] = _next_frame_uid
    return _frame_uid_map[frame]


def _get_line_meta(frame, lineno):
    func_name = frame.f_code.co_name if frame is not None else ''
    first_lineno = frame.f_code.co_firstlineno if frame is not None else 0
    code_text = _code_lines[lineno - 1].strip() if 1 <= lineno <= len(_code_lines) else ''
    occ = _line_occurrences.get((func_name, first_lineno, lineno), 1)
    return code_text, func_name, occ


def _apply_model_mutation(new_payload, new_meta=None):
    if isinstance(new_meta, dict):
        _model_meta.clear()
        _model_meta.update(new_meta)

    if (new_payload is None and new_meta is None) or _visual_model is None:
        return

    # 1. Optional custom proxy hook
    if hasattr(_visual_model, 'apply_mutation') and callable(_visual_model.apply_mutation):
        sig = inspect.signature(_visual_model.apply_mutation)
        params = list(sig.parameters.values())
        accepts_meta = (
            len(params) >= 2
            or any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
        )
        if accepts_meta:
            _visual_model.apply_mutation(new_payload, new_meta)
        else:
            _visual_model.apply_mutation(new_payload)
        return

    if new_payload is None:
        return

    # 2. Build a fresh proxy with the exact same factory
    fresh = create_visual_model(new_payload)

    # 3. Patch built-in container subclasses in-place (preserving id(_visual_model) and bypassing proxy hooks)
    if isinstance(_visual_model, dict) and isinstance(fresh, dict):
        dict.clear(_visual_model)
        dict.update(_visual_model, dict.items(fresh))
    elif isinstance(_visual_model, list) and isinstance(fresh, list):
        raw_items = [list.__getitem__(fresh, i) for i in range(list.__len__(fresh))]
        list.__setitem__(_visual_model, slice(None), raw_items)
    elif isinstance(_visual_model, deque) and isinstance(fresh, deque):
        deque.clear(_visual_model)
        deque.extend(_visual_model, fresh)
    elif isinstance(_visual_model, set) and isinstance(fresh, set):
        set.clear(_visual_model)
        set.update(_visual_model, fresh)
    elif hasattr(fresh, '__dict__') and hasattr(_visual_model, '__dict__'):
        _visual_model.__dict__.update(fresh.__dict__)


_MUTATION_PARSE_ERROR = object()


def _parse_mutation_expr(raw_expr, old_val=None):
    s = str(raw_expr).strip()
    if s in ('∞', 'inf', '+inf', 'Infinity'):
        return math.inf, None
    if s in ('-∞', '-inf', '-Infinity'):
        return -math.inf, None

    ast_root = None
    try:
        ast_root = ast.parse(s, mode='eval').body
    except SyntaxError:
        ast_root = None

    eval_globals = {
        '__builtins__': {},
        'inf': math.inf,
        'nan': math.nan,
        'math': math,
        'set': set,
        'frozenset': frozenset,
        'tuple': tuple,
        'list': list,
        'dict': dict,
        'True': True,
        'False': False,
        'None': None,
    }
    # Expose the variable's own constructor dynamically (e.g. deque, Counter, OrderedDict)
    if old_val is not None:
        old_cls = type(old_val)
        if not old_cls.__name__.startswith('_') and old_cls.__name__ not in eval_globals:
            eval_globals[old_cls.__name__] = old_cls

    if _visual_model is not None and hasattr(_visual_model, 'get_eval_globals') and callable(_visual_model.get_eval_globals):
        try:
            extra_globals = _visual_model.get_eval_globals()
            if isinstance(extra_globals, dict):
                for _k, _v in extra_globals.items():
                    if isinstance(_k, str) and _k.isidentifier() and _k not in eval_globals:
                        eval_globals[_k] = _v
        except Exception:
            pass

    try:
        parsed = eval(s, eval_globals, {})
    except Exception:
        try:
            parsed = ast.literal_eval(s)
        except Exception:
            is_old_container = (
                isinstance(old_val, (Mapping, AbstractSet))
                or _is_non_text_sequence(old_val)
            )
            if is_old_container:
                return _MUTATION_PARSE_ERROR, None
            parsed = s

    if _visual_model is not None and hasattr(_visual_model, 'coerce_mutation_value') and callable(_visual_model.coerce_mutation_value):
        try:
            parsed = _visual_model.coerce_mutation_value(parsed, old_val)
        except Exception:
            return _MUTATION_PARSE_ERROR, None
    return parsed, ast_root


def _flush_frame_locals(frame):
    try:
        import ctypes
        fn = ctypes.pythonapi.PyFrame_LocalsToFast
        fn.argtypes = [ctypes.py_object, ctypes.c_int]
        fn.restype = None
        fn(frame, 0)
    except Exception:
        pass


def _is_non_text_sequence(obj):
    return isinstance(obj, Sequence) and not isinstance(obj, (str, bytes, bytearray, range, memoryview))


def _update_container_preserving_type(old_val, new_val, ast_root):
    """
    Updates a container while preserving its original Python type when the user
    edited its contents as a plain literal (or matched its exact type).
    Returns (handled_in_place_or_coerced, value_to_bind, needs_rebind).
    """
    same_exact_type = type(old_val) is type(new_val)

    # 1. Mapping family (dict, OrderedDict, Counter, defaultdict, custom mappings)
    if isinstance(old_val, Mapping) and isinstance(new_val, Mapping) and (
        same_exact_type or isinstance(ast_root, ast.Dict)
    ):
        if isinstance(old_val, MutableMapping):
            old_val.clear()
            old_val.update(new_val)
            return True, old_val, False
        try:
            return True, type(old_val)(new_val), True
        except Exception:
            return False, new_val, True

    # 2. Sequence family (list, deque, tuple, custom sequences)
    if _is_non_text_sequence(old_val) and _is_non_text_sequence(new_val) and (
        same_exact_type
        or isinstance(ast_root, ast.List)
        or (isinstance(ast_root, ast.Tuple) and isinstance(old_val, tuple))
    ):
        if isinstance(old_val, MutableSequence):
            old_val.clear()
            old_val.extend(new_val)
            return True, old_val, False
        try:
            return True, type(old_val)(new_val), True
        except Exception:
            return False, new_val, True

    # 3. Set family (set, frozenset, custom sets)
    if isinstance(old_val, AbstractSet):
        coerced_set = None
        if isinstance(new_val, AbstractSet) and (same_exact_type or isinstance(ast_root, ast.Set)):
            coerced_set = new_val
        elif isinstance(new_val, dict) and len(new_val) == 0 and isinstance(ast_root, ast.Dict):
            coerced_set = ()
        elif _is_non_text_sequence(new_val) and isinstance(ast_root, (ast.List, ast.Tuple)):
            try:
                coerced_set = set(new_val)
            except TypeError:
                coerced_set = None
        if coerced_set is not None:
            if isinstance(old_val, MutableSet):
                old_val.clear()
                old_val.update(coerced_set)
                return True, old_val, False
            try:
                return True, type(old_val)(coerced_set), True
            except Exception:
                return False, new_val, True

    return False, new_val, True


def _apply_var_overrides(frame, var_overrides, step_idx=None):
    if frame is None or not isinstance(var_overrides, dict) or not var_overrides:
        return
    loc = frame.f_locals
    changed_binding = False
    for var_name, raw_expr in var_overrides.items():
        if not var_name or str(var_name).startswith('_'):
            continue
        has_old = var_name in loc
        old_val = loc.get(var_name, None)
        new_val, ast_root = _parse_mutation_expr(raw_expr, old_val if has_old else None)
        if new_val is _MUTATION_PARSE_ERROR:
            _mutation_warnings.append({
                'stepIdx': step_idx,
                'varName': str(var_name),
                'expr': str(raw_expr),
                'message': f"Could not parse container expression for '{var_name}': {raw_expr!r}",
            })
            continue

        if has_old:
            _, final_val, needs_rebind = _update_container_preserving_type(old_val, new_val, ast_root)
            if needs_rebind:
                loc[var_name] = final_val
                changed_binding = True
        else:
            loc[var_name] = new_val
            changed_binding = True

    if changed_binding:
        _flush_frame_locals(frame)

    if _visual_model is not None and hasattr(_visual_model, 'on_vars_mutated'):
        try:
            _visual_model.on_vars_mutated(var_overrides, dict(frame.f_locals))
        except Exception:
            pass

    if _visual_model is not None and hasattr(_visual_model, '_sync_from_locals'):
        try:
            _visual_model._sync_from_locals(dict(frame.f_locals))
        except Exception:
            pass


def _apply_step_mutation(frame, mut, step_idx=None):
    if not isinstance(mut, dict):
        return
    if mut.get('modelData') is not None or mut.get('modelMeta') is not None:
        _apply_model_mutation(mut.get('modelData'), mut.get('modelMeta'))
    if mut.get('varOverrides'):
        _apply_var_overrides(frame, mut.get('varOverrides'), step_idx=step_idx)


def _emit_step(frame, lineno, state_vars, event='line', visual=None):
    code_text, func_name, occ = _get_line_meta(frame, lineno)
    if visual is None:
        visual = _visual_model.snapshot() if (_visual_model is not None and hasattr(_visual_model, 'snapshot')) else {}
    _trace_steps.append({
        'event': event,
        'line': lineno,
        'code': code_text,
        'func': func_name,
        'occurrence': occ,
        'runtime': 'python',
        'stateVars': state_vars,
        'stdoutDelta': _consume_stdout_delta(),
        'visual': visual,
    })
    if not _count_only and event != 'return' and _mutations_by_step:
        cur_idx = len(_trace_steps) - 1
        mut = _mutations_by_step.pop(cur_idx, None)
        if mut is not None:
            _apply_step_mutation(frame, mut, step_idx=cur_idx)


def _build_ast_line_info(code_str):
    loop_targets = {}
    assign_targets = {}
    while_lines = set()
    top_level_funcs = []
    line_occurrences = {}
    lines = (code_str or '').splitlines()

    try:
        tree = ast.parse(code_str or '')
    except (SyntaxError, ValueError):
        return loop_targets, assign_targets, while_lines, top_level_funcs, line_occurrences

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith('__'):
            top_level_funcs.append(node.name)

    def _collect_func_occurrences(func_node):
        if not (hasattr(func_node, 'lineno') and hasattr(func_node, 'end_lineno')):
            return
        excluded_lines = set()
        nested_funcs = []

        def _find_nested_scopes(parent):
            for child in ast.iter_child_nodes(parent):
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    nested_funcs.append(child)
                    if hasattr(child, 'lineno') and hasattr(child, 'end_lineno'):
                        for ln in range(child.lineno + 1, min(child.end_lineno, len(lines)) + 1):
                            excluded_lines.add(ln)
                elif isinstance(child, ast.ClassDef):
                    if hasattr(child, 'lineno') and hasattr(child, 'end_lineno'):
                        for ln in range(child.lineno + 1, min(child.end_lineno, len(lines)) + 1):
                            excluded_lines.add(ln)
                    _find_nested_scopes(child)
                else:
                    _find_nested_scopes(child)

        _find_nested_scopes(func_node)

        seen_counts = {}
        end_ln = min(func_node.end_lineno, len(lines))
        for ln in range(func_node.lineno, end_ln + 1):
            if ln in excluded_lines:
                continue
            text = lines[ln - 1].strip()
            if text:
                seen_counts[text] = seen_counts.get(text, 0) + 1
                line_occurrences[(func_node.name, func_node.lineno, ln)] = seen_counts[text]

        for nf in nested_funcs:
            _collect_func_occurrences(nf)

    def _visit_top_scopes(parent):
        for child in ast.iter_child_nodes(parent):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                _collect_func_occurrences(child)
            else:
                _visit_top_scopes(child)

    _visit_top_scopes(tree)

    for node in ast.walk(tree):
        if isinstance(node, (ast.For, ast.AsyncFor)) and hasattr(node, 'lineno'):
            names = [
                sub.id for sub in ast.walk(node.target)
                if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Store)
            ]
            if names:
                loop_targets.setdefault(node.lineno, []).extend(names)
        elif isinstance(node, ast.Assign) and hasattr(node, 'lineno'):
            names = [
                sub.id for t in node.targets for sub in ast.walk(t)
                if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Store)
            ]
            if names:
                assign_targets.setdefault(node.lineno, []).extend(names)
        elif isinstance(node, (ast.AnnAssign, ast.AugAssign, ast.NamedExpr)) and hasattr(node, 'lineno') and node.target:
            names = [
                sub.id for sub in ast.walk(node.target)
                if isinstance(sub, ast.Name) and isinstance(sub.ctx, ast.Store)
            ]
            if names:
                assign_targets.setdefault(node.lineno, []).extend(names)
        elif isinstance(node, ast.While) and hasattr(node, 'lineno'):
            while_lines.add(node.lineno)

    return loop_targets, assign_targets, while_lines, top_level_funcs, line_occurrences


def _extract_algo_line(exc_tb):
    tb_list = traceback.extract_tb(exc_tb)
    for frame_summary in reversed(tb_list):
        if frame_summary.filename == '<algorithm>':
            return frame_summary.lineno
    return _trace_steps[-1]['line'] if _trace_steps else None


def _parse_arg_value(v_str, visual_model=None):
    if visual_model is not None and hasattr(visual_model, 'parse_raw_arg') and callable(visual_model.parse_raw_arg):
        handled, parsed = visual_model.parse_raw_arg(v_str)
        if handled:
            return parsed
    if isinstance(v_str, (int, float, bool)) or v_str is None:
        val = v_str
    else:
        s_val = str(v_str).strip()
        try:
            val = ast.literal_eval(s_val)
        except (ValueError, SyntaxError):
            val = s_val
    if val is not None and visual_model is not None and hasattr(visual_model, 'parse_arg') and callable(visual_model.parse_arg):
        val = visual_model.parse_arg(val)
    return val


def _py_type_name(val):
    if hasattr(val, '__visual_serialize__') and callable(val.__visual_serialize__):
        val = val.__visual_serialize__()
    tname = type(val).__name__
    return 'None' if tname == 'NoneType' else tname


def _build_state_vars(frame, executed_lineno, run_fallback=True):
    frame_param_names = _get_frame_param_names(frame)
    assigned_names = _assign_targets.get(executed_lineno, [])
    if assigned_names and _visual_model is not None and hasattr(_visual_model, 'on_frame_assigned'):
        _visual_model.on_frame_assigned(frame, assigned_names, frame_param_names)

    loc = dict(frame.f_locals)

    fid = _get_frame_uid(frame)
    frame_exhausted = _exhausted_loop_vars_by_frame.setdefault(fid, set())
    if assigned_names:
        frame_exhausted.difference_update(assigned_names)
    loop_var_names = _loop_targets.get(executed_lineno, [])
    if loop_var_names:
        if getattr(_visual_model, '_loop_exhausted_on_step', False):
            frame_exhausted.update(loop_var_names)
        else:
            frame_exhausted.difference_update(loop_var_names)

    loop_var_vals = [
        loc[name] for name in loop_var_names
        if name in loc and name not in frame_param_names and name not in frame_exhausted
    ]
    if run_fallback and _visual_model is not None and hasattr(_visual_model, 'on_line_fallback'):
        _visual_model.on_line_fallback(
            loop_var_vals,
            loc,
            is_while_line=(executed_lineno in _while_lines)
        )

    is_entry = (frame is _entry_frame)
    state_vars = {}
    state_var_types = {}
    for k, v in loc.items():
        if (
            not k.startswith('_')
            and not (is_entry and _visual_model is not None and k == _first_param)
            and v is not _visual_model
            and k not in frame_exhausted
            and not inspect.isfunction(v)
            and not inspect.ismodule(v)
        ):
            state_vars[k] = _serialize(v)
            state_var_types[k] = _py_type_name(v)

    if _visual_model is not None and hasattr(_visual_model, 'enhance_state_vars'):
        _visual_model.enhance_state_vars(state_vars, loc, _first_param)

    state_vars['__types__'] = state_var_types
    return state_vars


_old_rec_limit = sys.getrecursionlimit()
_old_builtin_input = builtins.input
_old_builtin_print = builtins.print
_old_stdin = sys.stdin
_old_stdout = sys.stdout

try:
    _loaded_meta = _load_json_global('_model_meta_json', {})
    _model_meta = _loaded_meta if isinstance(_loaded_meta, dict) else {}
    _has_model_data = bool(globals().get('_has_model_data', '_model_payload_json' in globals()))
    _payload = _load_json_global('_model_payload_json', None)
    _user_choices = list(_load_json_global('_user_choices_json', []))
    _user_inputs = deque(_load_json_global('_user_inputs_json', []))
    _raw_mutations = _load_json_global('_mutations_json', [])
    _mutations_by_step = {}
    if isinstance(_raw_mutations, list):
        for _m in _raw_mutations:
            if isinstance(_m, dict) and isinstance(_m.get('stepIdx'), int):
                _mutations_by_step[_m['stepIdx']] = _m
    _extra_args = _load_json_global('_extra_args_json', [])
    _raw_kwargs = _load_json_global('_raw_kwargs_json', {})
    _proxy_code = globals().get('_proxy_code', '')
    _user_code = globals().get('_user_code', '')
    _func_name = globals().get('_func_name', '')

    try:
        _MAX_STEPS = int(globals().get('_MAX_STEPS', 9999) or 9999)
    except (TypeError, ValueError):
        _MAX_STEPS = 9999

    try:
        _MAX_REC_LIMIT = int(globals().get('_MAX_RECURSION_LIMIT', 250) or 250)
    except (TypeError, ValueError):
        _MAX_REC_LIMIT = 250

    _proxy_ns = {
        '__builtins__': builtins,
        'sys': sys,
        'json': json,
        'math': math,
        'deque': deque,
        '_model_meta': _model_meta,
        '_sim_mode': 'auto' if _count_only else globals().get('_sim_mode', 'auto'),
        '_user_choices': _user_choices,
        '_user_inputs': _user_inputs,
        '_WaitForUserChoice': _WaitForUserChoice,
        '_serialize': _serialize,
    }
    if isinstance(_proxy_code, str) and _proxy_code.strip():
        exec(compile(_proxy_code, '<model_proxy>', 'exec'), _proxy_ns)
    create_visual_model = (
        _proxy_ns['create_visual_model']
        if callable(_proxy_ns.get('create_visual_model'))
        else _fallback_create_visual_model
    )

    _code_lines = (_user_code or '').splitlines()

    builtins.input = _custom_input
    builtins.print = _custom_print
    sys.stdin = _CustomStdin()
    sys.stdout = _CustomStdout()

    def _charge_steps(cost):
        global _step_count
        if not _count_only or cost <= 0:
            return
        _step_count += int(cost)
        if _step_count > _MAX_STEPS:
            raise _StepLimitExceeded(
                f"Time Limit Exceeded: execution exceeded {_MAX_STEPS:,} steps.",
                line=_last_executed_line,
            )

    class _CountedList(list):
        """Lightweight list subclass for _count_only mode that charges true C-level costs."""
        def sort(self, *, key=None, reverse=False):
            n = len(self)
            if n > 1:
                _charge_steps(n * math.log2(n))
            return super().sort(key=key, reverse=reverse)

        def pop(self, index=-1):
            n = len(self)
            idx = index if index >= 0 else n + index
            if 0 <= idx < n - 1:
                _charge_steps(n - idx)
            return super().pop(index)

        def insert(self, index, obj):
            n = len(self)
            idx = max(0, min(n, index if index >= 0 else n + index))
            if idx < n:
                _charge_steps(n - idx)
            return super().insert(index, obj)

        def remove(self, value):
            _charge_steps(len(self))
            return super().remove(value)

        def index(self, value, *args):
            _charge_steps(len(self))
            return super().index(value, *args)

        def count(self, value):
            _charge_steps(len(self))
            return super().count(value)

        def __contains__(self, item):
            _charge_steps(len(self))
            return super().__contains__(item)

        def __getitem__(self, key):
            res = super().__getitem__(key)
            if isinstance(key, slice):
                _charge_steps(len(res))
                return _CountedList(res)
            return res

    class _CountedDeque(deque):
        def __contains__(self, item):
            _charge_steps(len(self))
            return super().__contains__(item)

        def remove(self, value):
            _charge_steps(len(self))
            return super().remove(value)

        def index(self, value, *args):
            _charge_steps(len(self))
            return super().index(value, *args)

        def count(self, value):
            _charge_steps(len(self))
            return super().count(value)

        def rotate(self, n=1):
            if len(self) > 1:
                _charge_steps(min(abs(n), len(self)))
            return super().rotate(n)

    def _collect_counted(iterable):
        if hasattr(iterable, '__len__'):
            try:
                _charge_steps(len(iterable))
                return list(iterable)
            except OverflowError:
                _charge_steps(_MAX_STEPS + 1)
            except TypeError:
                pass
        items = []
        for item in iterable:
            _charge_steps(1)
            items.append(item)
        return items

    def _counted_sorted(iterable, /, *, key=None, reverse=False):
        items = _collect_counted(iterable)
        n = len(items)
        if n > 1:
            _charge_steps(n * max(0.0, math.log2(n) - 1.0))
        return builtins.sorted(items, key=key, reverse=reverse)

    def _counted_sum(iterable, /, start=0):
        items = _collect_counted(iterable)
        return builtins.sum(items, start)

    def _counted_min(*args, **kwargs):
        if len(args) == 1:
            items = _collect_counted(args[0])
            return builtins.min(items, **kwargs)
        _charge_steps(len(args))
        return builtins.min(*args, **kwargs)

    def _counted_max(*args, **kwargs):
        if len(args) == 1:
            items = _collect_counted(args[0])
            return builtins.max(items, **kwargs)
        _charge_steps(len(args))
        return builtins.max(*args, **kwargs)

    def _counted_any(iterable):
        for item in iterable:
            _charge_steps(1)
            if item:
                return True
        return False

    def _counted_all(iterable):
        for item in iterable:
            _charge_steps(1)
            if not item:
                return False
        return True

    _patched_originals.clear()

    def _patch_attr(target_obj, attr_name, wrapper_factory):
        orig = getattr(target_obj, attr_name, None)
        if orig is None:
            return
        _patched_originals.append((target_obj, attr_name, orig))
        setattr(target_obj, attr_name, wrapper_factory(orig))

    if _count_only:
        import heapq as _heapq_mod
        import bisect as _bisect_mod
        import collections as _collections_mod

        def _make_simple_wrapper(cost_fn):
            def _factory(orig):
                def _wrapped(*args, **kwargs):
                    try:
                        cost = cost_fn(*args, **kwargs)
                        if cost and cost > 0:
                            _charge_steps(cost)
                    except Exception:
                        pass
                    return orig(*args, **kwargs)
                return _wrapped
            return _factory

        def _make_iterable_nlogk_wrapper(orig):
            def _wrapped(n, iterable, key=None):
                items = _collect_counted(iterable)
                m = len(items)
                if m > 1:
                    k = max(1, min(int(n) if isinstance(n, int) else m, m))
                    _charge_steps(m * max(0.0, math.log2(max(2, k)) - 1.0))
                return orig(n, items, key=key)
            return _wrapped

        def _make_math_prod_wrapper(orig):
            def _wrapped(iterable, *, start=1):
                items = _collect_counted(iterable)
                return orig(items, start=start)
            return _wrapped

        def _make_counter_update_wrapper(orig):
            def _wrapped(self, iterable=None, /, **kwds):
                if iterable is not None:
                    if isinstance(iterable, Mapping):
                        _charge_steps(len(iterable))
                    else:
                        iterable = _collect_counted(iterable)
                if kwds:
                    _charge_steps(len(kwds))
                return orig(self, iterable, **kwds)
            return _wrapped

        def _bisect_span_log(a, x, lo=0, hi=None, **kwargs):
            n = (len(a) if hi is None else hi) - lo
            return math.log2(n) if n > 1 else 1

        _PATCH_TABLE = [
            # heapq
            (_heapq_mod, 'heappush', _make_simple_wrapper(lambda h, item: math.log2(len(h) + 1) if len(h) >= 1 else 1)),
            (_heapq_mod, 'heappop', _make_simple_wrapper(lambda h: math.log2(len(h)) if len(h) > 1 else 1)),
            (_heapq_mod, 'heapify', _make_simple_wrapper(lambda x: len(x))),
            (_heapq_mod, 'heappushpop', _make_simple_wrapper(lambda h, item: math.log2(len(h) + 1) if len(h) >= 1 else 1)),
            (_heapq_mod, 'heapreplace', _make_simple_wrapper(lambda h, item: math.log2(len(h)) if len(h) > 1 else 1)),
            (_heapq_mod, 'nlargest', _make_iterable_nlogk_wrapper),
            (_heapq_mod, 'nsmallest', _make_iterable_nlogk_wrapper),
            # bisect
            (_bisect_mod, 'bisect_left', _make_simple_wrapper(_bisect_span_log)),
            (_bisect_mod, 'bisect_right', _make_simple_wrapper(_bisect_span_log)),
            (_bisect_mod, 'bisect', _make_simple_wrapper(_bisect_span_log)),
            (_bisect_mod, 'insort_left', _make_simple_wrapper(lambda a, *args, **kw: len(a))),
            (_bisect_mod, 'insort_right', _make_simple_wrapper(lambda a, *args, **kw: len(a))),
            (_bisect_mod, 'insort', _make_simple_wrapper(lambda a, *args, **kw: len(a))),
            # math
            (math, 'factorial', _make_simple_wrapper(lambda n: max(1, int(n)))),
            (math, 'prod', _make_math_prod_wrapper),
            (math, 'gcd', _make_simple_wrapper(lambda *args: sum(max(1, abs(x).bit_length()) for x in args if isinstance(x, int)))),
            (math, 'lcm', _make_simple_wrapper(lambda *args: sum(max(1, abs(x).bit_length()) for x in args if isinstance(x, int)))),
            (math, 'comb', _make_simple_wrapper(lambda n, k: min(k, n - k) if 0 <= k <= n else 1)),
            (math, 'perm', _make_simple_wrapper(lambda n, k=None: (n if k is None else k) if n >= 0 else 1)),
            # collections.Counter & deque
            (_collections_mod.Counter, 'update', _make_counter_update_wrapper),
            (_collections_mod.Counter, 'most_common', _make_simple_wrapper(
                lambda self, n=None: len(self) * math.log2(max(2, len(self) if n is None else min(max(1, n), len(self)))) if len(self) > 1 else 1
            )),
            (_collections_mod, 'deque', lambda orig: _CountedDeque),
        ]

        for _target, _attr, _factory in _PATCH_TABLE:
            _patch_attr(_target, _attr, _factory)

    _ns = {
        '__builtins__': builtins,
        'print': _custom_print,
        'input': _custom_input,
    }
    if _count_only:
        _ns['sorted'] = _counted_sorted
        _ns['sum'] = _counted_sum
        _ns['min'] = _counted_min
        _ns['max'] = _counted_max
        _ns['any'] = _counted_any
        _ns['all'] = _counted_all
    def _module_guard_tracer(frame, event, arg):
        global _step_count
        if frame.f_code.co_filename != '<algorithm>':
            return None
        if event == 'line':
            _step_count += 1
            if _step_count > _MAX_STEPS:
                raise _StepLimitExceeded(
                    f"Module-level execution exceeded {_MAX_STEPS} steps (possible infinite loop).",
                    line=frame.f_lineno,
                )
        return _module_guard_tracer

    sys.settrace(_module_guard_tracer)
    try:
        exec(compile(_user_code or '', '<algorithm>', 'exec'), _ns)
    finally:
        sys.settrace(None)
        _step_count = 0

    _loop_targets, _assign_targets, _while_lines, _top_level_funcs, _line_occurrences = _build_ast_line_info(_user_code)

    if (not _func_name or _func_name not in _ns or str(_func_name).startswith('__')) and _top_level_funcs:
        _func_name = _top_level_funcs[0]

    if not _func_name or _func_name not in _ns:
        raise NameError(f"Function '{_func_name}' was not found in the algorithm file.")

    _fn = _ns[_func_name]
    _sig_params = list(inspect.signature(_fn).parameters.keys())
    _first_param = _sig_params[0] if _sig_params else 'data'

    def _wrap_counted_payload(obj):
        if isinstance(obj, list):
            return _CountedList(_wrap_counted_payload(x) for x in obj)
        if isinstance(obj, dict):
            return {k: _wrap_counted_payload(v) for k, v in obj.items()}
        return obj

    _has_custom_proxy = create_visual_model is not _fallback_create_visual_model
    if _has_custom_proxy:
        _visual_model = create_visual_model(_payload)
    elif _has_model_data:
        _visual_model = (
            _wrap_counted_payload(_payload)
            if _count_only
            else create_visual_model(_payload)
        )
    else:
        _visual_model = None

    _eval_args = [
        _parse_arg_value(_v, _visual_model)
        for _v in (_extra_args if isinstance(_extra_args, list) else [])
    ]
    _eval_kwargs = {}
    if isinstance(_raw_kwargs, dict):
        for _k, _v_str in _raw_kwargs.items():
            _eval_kwargs[_k] = _parse_arg_value(_v_str, _visual_model)

    def _tracer(frame, event, arg):
        global _step_count, _last_executed_line, _entry_frame
        if not _is_tracked_frame(frame):
            return None

        fid = _get_frame_uid(frame)

        if event == 'exception':
            _unwinding_frames.add(fid)
            return _tracer
        if event not in ('call', 'line', 'return'):
            return _tracer

        if event == 'call':
            _unwinding_frames.discard(fid)
            is_gen_resume = frame in _suspended_gen_frames
            if is_gen_resume:
                _suspended_gen_frames.discard(frame)

            caller = frame.f_back
            if (
                _entry_frame is None
                and frame.f_code.co_name == _func_name
                and not _is_tracked_frame(caller)
            ):
                _entry_frame = frame

            if _is_tracked_frame(caller):
                caller_fid = _get_frame_uid(caller)
                caller_pending = _pending_steps.pop(caller_fid, None)
                if caller_pending is not None:
                    _last_executed_line = caller_pending['line']
                    caller_state = _build_state_vars(caller, caller_pending['line'])
                    _emit_step(caller, caller_pending['line'], caller_state)
                if not is_gen_resume and hasattr(_visual_model, 'on_call'):
                    _visual_model.on_call(frame, _first_param)
                if hasattr(_visual_model, 'on_step_start'):
                    _visual_model.on_step_start()
            return _tracer

        if event == 'line':
            _step_count += 1
            if _step_count > _MAX_STEPS:
                raise _StepLimitExceeded(
                    f"Execution exceeded {_MAX_STEPS} steps (possible infinite loop).",
                    line=frame.f_lineno,
                )

            _unwinding_frames.discard(fid)
            pending = _pending_steps.pop(fid, None)
            if pending is not None:
                executed_line = pending['line']
                _last_executed_line = executed_line
                state_vars = _build_state_vars(frame, executed_line)
                _emit_step(frame, executed_line, state_vars)
            else:
                _last_executed_line = frame.f_lineno

            if hasattr(_visual_model, 'on_step_start'):
                _visual_model.on_step_start()
            _pending_steps[fid] = {'line': frame.f_lineno}
            return _tracer

        # event == 'return'
        is_unwinding = fid in _unwinding_frames
        _unwinding_frames.discard(fid)
        if is_unwinding:
            _pending_steps.pop(fid, None)
            _frame_uid_map.pop(frame, None)
            _exhausted_loop_vars_by_frame.pop(fid, None)
            _suspended_gen_frames.discard(frame)
            return _tracer

        is_yield = _is_generator_yield(frame)
        pending = _pending_steps.pop(fid, None)
        executed_line = pending['line'] if pending is not None else frame.f_lineno
        _last_executed_line = executed_line

        state_vars = _build_state_vars(frame, executed_line, run_fallback=(pending is not None))

        if pending is not None:
            _emit_step(frame, pending['line'], state_vars)

        if is_yield:
            _suspended_gen_frames.add(frame)
            caller = frame.f_back
            if _is_tracked_frame(caller):
                caller_fid = _get_frame_uid(caller)
                _pending_steps.setdefault(caller_fid, {'line': caller.f_lineno})
            return _tracer

        _frame_uid_map.pop(frame, None)
        _exhausted_loop_vars_by_frame.pop(fid, None)
        _suspended_gen_frames.discard(frame)

        if frame is _entry_frame:
            ret_val = _serialize(arg)
            ret_state_vars = dict(state_vars)
            ret_state_vars['return'] = ret_val
            ret_types = dict(ret_state_vars.get('__types__', {}))
            ret_types['return'] = _py_type_name(arg)
            ret_state_vars['__types__'] = ret_types
            final_visual = (
                _visual_model.on_return(arg)
                if hasattr(_visual_model, 'on_return')
                else (_visual_model.snapshot() if hasattr(_visual_model, 'snapshot') else {})
            )
            _emit_step(frame, frame.f_lineno, ret_state_vars, event='return', visual=final_visual)
        else:
            caller = frame.f_back
            if _is_tracked_frame(caller):
                caller_fid = _get_frame_uid(caller)
                _pending_steps.setdefault(caller_fid, {'line': caller.f_lineno})
                if hasattr(_visual_model, 'on_subcall_return'):
                    _visual_model.on_subcall_return(
                        caller,
                        _first_param,
                        _loop_targets.get(caller.f_lineno, [])
                    )

        return _tracer

    def _count_tracer(frame, event, arg):
        global _step_count, _last_executed_line
        if frame is None or frame.f_code.co_filename != '<algorithm>':
            return None
        if event == 'line':
            _last_executed_line = frame.f_lineno
            _step_count += 1
            if _step_count > _MAX_STEPS:
                raise _StepLimitExceeded(
                    f"Time Limit Exceeded: execution exceeded {_MAX_STEPS:,} steps.",
                    line=frame.f_lineno,
                )
        return _count_tracer

    _fn_params = list(inspect.signature(_fn).parameters.values())
    _accepts_positional = any(
        p.kind in (
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
            inspect.Parameter.VAR_POSITIONAL,
        )
        for p in _fn_params
    )

    sys.setrecursionlimit(_MAX_REC_LIMIT)
    _mon_tool_id = None
    if _count_only and hasattr(sys, 'monitoring'):
        try:
            _mon = sys.monitoring
            _mon_tool_id = _mon.OPTIMIZER_ID
            _mon.use_tool_id(_mon_tool_id, 'ss_complexity_counter')

            def _mon_line_cb(code, line_number):
                global _step_count, _last_executed_line
                if code.co_filename != '<algorithm>':
                    return _mon.DISABLE
                _last_executed_line = line_number
                _step_count += 1
                if _step_count > _MAX_STEPS:
                    raise _StepLimitExceeded(
                        f"Time Limit Exceeded: execution exceeded {_MAX_STEPS:,} steps.",
                        line=line_number,
                    )

            _mon.register_callback(_mon_tool_id, _mon.events.LINE, _mon_line_cb)
            _mon.set_events(_mon_tool_id, _mon.events.LINE)
        except Exception:
            _mon_tool_id = None

    if _mon_tool_id is None:
        sys.settrace(_count_tracer if _count_only else _tracer)

    try:
        if _accepts_positional and _visual_model is not None and _first_param not in _eval_kwargs:
            _return_val = _fn(_visual_model, *_eval_args, **_eval_kwargs)
        elif _accepts_positional:
            _return_val = _fn(*_eval_args, **_eval_kwargs)
        else:
            _return_val = _fn(**_eval_kwargs)
    finally:
        if _mon_tool_id is not None:
            try:
                _mon = sys.monitoring
                _mon.set_events(_mon_tool_id, 0)
                _mon.register_callback(_mon_tool_id, _mon.events.LINE, None)
                _mon.free_tool_id(_mon_tool_id)
            except Exception:
                pass
        sys.settrace(None)

    if not _count_only and hasattr(_visual_model, 'finalize_steps'):
        _visual_model.finalize_steps(_trace_steps)

except _WaitForUserChoice as pause_exc:
    _, _, _tb = sys.exc_info()
    if _count_only:
        _error_info = {
            'type': 'InteractiveInputError',
            'message': 'Interactive input() / manual choice is not supported during TLE check.',
            'line': _extract_algo_line(_tb),
        }
    else:
        _pause_frame = None
        _curr_tb = _tb
        while _curr_tb is not None:
            if _is_tracked_frame(_curr_tb.tb_frame):
                _pause_frame = _curr_tb.tb_frame
            _curr_tb = _curr_tb.tb_next

        if _pause_frame is not None:
            _pfid = _get_frame_uid(_pause_frame)
            _pending = _pending_steps.pop(_pfid, None)
            _pline = (
                _pending['line']
                if _pending is not None
                else (_last_executed_line if _last_executed_line is not None else _pause_frame.f_lineno)
            )
            _pstate = _build_state_vars(_pause_frame, _pline, run_fallback=False)
            for _lvar in _loop_targets.get(_pline, []):
                _pstate.pop(_lvar, None)
            _pvis = _visual_model.snapshot() if (_visual_model is not None and hasattr(_visual_model, 'snapshot')) else {}
            if _visual_model is not None and hasattr(_visual_model, 'on_pause'):
                _visual_model.on_pause(_pvis, pause_exc.interaction)
            _emit_step(_pause_frame, _pline, _pstate, visual=_pvis)

        if _visual_model is not None and hasattr(_visual_model, 'finalize_steps'):
            _visual_model.finalize_steps(_trace_steps, is_paused_for_choice=True)
        if _trace_steps:
            _trace_steps[-1]['interaction'] = pause_exc.interaction

except _StepLimitExceeded as e:
    if not _count_only and _visual_model is not None and hasattr(_visual_model, 'finalize_steps'):
        _visual_model.finalize_steps(_trace_steps)
    _error_info = {
        'type': 'InfiniteLoopError',
        'message': str(e),
        'line': e.line if e.line is not None else (_trace_steps[-1]['line'] if _trace_steps else 1),
        'stepCount': _step_count
    }
except SystemExit as e:
    if not _count_only and _visual_model is not None and hasattr(_visual_model, 'finalize_steps'):
        _visual_model.finalize_steps(_trace_steps)
    _, _, _tb = sys.exc_info()
    _error_info = {
        'type': 'SystemExit',
        'message': f"Program exited with code {e.code!r}" if e.code is not None else "Program exited.",
        'line': _extract_algo_line(_tb)
    }
except RecursionError:
    if not _count_only and _visual_model is not None and hasattr(_visual_model, 'finalize_steps'):
        _visual_model.finalize_steps(_trace_steps)
    _, _, _tb = sys.exc_info()
    _error_info = {
        'type': 'RecursionError',
        'message': 'Maximum recursion depth exceeded.',
        'line': _extract_algo_line(_tb)
    }
except SyntaxError as e:
    _error_info = {
        'type': 'SyntaxError',
        'message': f"{e.msg} (line {e.lineno})",
        'line': e.lineno
    }
except Exception as e:
    if not _count_only and _visual_model is not None and hasattr(_visual_model, 'finalize_steps'):
        _visual_model.finalize_steps(_trace_steps)
    _, _, _tb = sys.exc_info()
    _error_info = {
        'type': type(e).__name__,
        'message': str(e),
        'line': _extract_algo_line(_tb)
    }
finally:
    sys.settrace(None)
    for _target_obj, _attr_name, _orig_val in reversed(_patched_originals):
        try:
            setattr(_target_obj, _attr_name, _orig_val)
        except Exception:
            pass
    builtins.input = _old_builtin_input
    builtins.print = _old_builtin_print
    sys.stdin = _old_stdin
    sys.stdout = _old_stdout
    sys.setrecursionlimit(_old_rec_limit)

json.dumps({
    'steps': [] if _count_only else _trace_steps,
    'error': _error_info,
    'mutationWarnings': [] if _count_only else _mutation_warnings,
    'stdout': '' if _count_only else ''.join(_stdout_buffer),
    'stepCount': _step_count,
    'tleExceeded': bool(_error_info and _error_info.get('type') == 'InfiniteLoopError'),
    'returnValue': None if _count_only else _serialize(_return_val),
    'elapsedMs': round((time.perf_counter() - _start_time) * 1000, 2)
}, default=str)