"""The keyframe files' layout (anims/*.json): plain JSON, one keyframe per line, so they read and diff well."""
import json


def dumps(o, ind=0):
    sp = '  ' * ind
    if isinstance(o, dict):
        items = ['%s  %s: %s' % (sp, json.dumps(k), dumps(v, ind + 1).lstrip()) for k, v in o.items()]
        return sp + '{\n' + ',\n'.join(items) + '\n' + sp + '}'
    if isinstance(o, list) and o and isinstance(o[0], list) and len(o[0]) == 2 and isinstance(o[0][1], list):
        return sp + '[\n' + ',\n'.join('%s  %s' % (sp, json.dumps(x)) for x in o) + '\n' + sp + ']'
    if isinstance(o, list) and o and isinstance(o[0], str):
        return sp + '[\n' + ',\n'.join('%s  %s' % (sp, json.dumps(x)) for x in o) + '\n' + sp + ']'
    return sp + json.dumps(o)
