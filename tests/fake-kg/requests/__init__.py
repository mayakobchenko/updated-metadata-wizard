"""
A stand-in for the `requests` package that answers python_upload_json.py from an in-memory Knowledge Graph.

tests/upload-script.test.mjs puts this folder first on PYTHONPATH, so `import requests` in the upload script loads
this module. Nothing is sent over the network.

Environment:
  FAKE_KG_STATE  JSON file with {"instances": [...], "neighbors": {uuid: {"inbound": [...]}}, "goneOnPatch": [uuid]}.
                 Each instance is stored the way the KG returns it: "@id" (a KG URL), "@type" and properties under
                 their full openMINDS IRIs, plus the space under "space". An instance in "goneOnPatch" is listed and
                 read, but deleted just before the first PATCH of it, which then answers 404 (an instance deleted
                 by someone else while the upload runs).
  FAKE_KG_LOG    file that receives one JSON line per request: {"method", "uuid", "space", "body"}. On exit the
                 last line is {"method": "STATE", "instances": [...]} with what the fake KG holds at the end.

Behaviour, modelled on the KG v3 instances endpoint:
  GET  /instances?type=T&space=S&from=&size=  lists the instances of that type and space, in pages
  GET  /instances/<uuid>                      one instance (404 if unknown)
  GET  /instances/<uuid>/neighbors            what FAKE_KG_STATE["neighbors"] gives for it (empty otherwise)
  POST /instances/<uuid>?space=S              creates it (409 if the id exists)
  PATCH /instances/<uuid>?space=S             replaces the properties it is sent and keeps the others (404 if unknown)
  DELETE /instances/<uuid>                    removes it (404 if unknown)
  Neighbours: without FAKE_KG_STATE["neighbors"] entry the "inbound" list is computed from the stored instances: those
  whose properties mention the uuid.
"""
import atexit
import json
import os
from urllib.parse import parse_qs, urlparse

V = "https://openminds.om-i.org/props/"
KG_PREFIX = "https://kg.ebrains.eu/api/instances/"
SPACE_KEY = "https://core.kg.ebrains.eu/vocab/meta/space"


class exceptions:
    class ConnectionError(Exception):
        pass

    class Timeout(Exception):
        pass


class Response:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}
        self.text = json.dumps(self._payload)

    @property
    def ok(self):
        return 200 <= self.status_code < 300

    def json(self):
        return self._payload


def _load_state():
    path = os.environ.get("FAKE_KG_STATE")
    if not path:
        return {"instances": [], "neighbors": {}}
    with open(path, encoding="utf-8") as f:
        state = json.load(f)
    state.setdefault("instances", [])
    state.setdefault("neighbors", {})
    state.setdefault("goneOnPatch", [])
    return state


_state = _load_state()
_instances = {inst["@id"].split("/")[-1]: inst for inst in _state["instances"]}


def _log(entry):
    path = os.environ.get("FAKE_KG_LOG")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")


@atexit.register
def _log_final_state():
    _log({"method": "STATE", "instances": list(_instances.values())})


def _expand(body):
    """The upload script sends short property names under an @vocab context; the KG stores full IRIs."""
    out = {}
    for key, value in body.items():
        if key == "@context":
            continue
        out[key if key.startswith("@") else V + key] = value
    return out


def _parse(url):
    parsed = urlparse(url)
    query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
    parts = parsed.path.rstrip("/").split("/")
    after = parts[parts.index("instances") + 1:] if "instances" in parts else []
    uuid = after[0] if after else None
    sub = after[1] if len(after) > 1 else None
    return uuid, sub, query


def get(url=None, headers=None, timeout=None, **kwargs):
    uuid, sub, query = _parse(url)
    _log({"method": "GET", "uuid": uuid, "sub": sub, "type": query.get("type"), "space": query.get("space")})
    if uuid is None:
        wanted_type = query.get("type")
        wanted_space = query.get("space")
        matches = [i for i in _instances.values()
                   if wanted_type in (i.get("@type") or [])
                   and (wanted_space is None or i.get("space") == wanted_space)]
        start = int(query.get("from", 0))
        size = int(query.get("size", 100))
        return Response(200, {"data": matches[start:start + size]})
    if sub == "neighbors":
        if uuid in _state["neighbors"]:
            return Response(200, {"data": _state["neighbors"][uuid]})
        inbound = [{"id": i["@id"].split("/")[-1], "types": i.get("@type") or []}
                   for i in _instances.values() if i["@id"].split("/")[-1] != uuid and uuid in json.dumps(i)]
        return Response(200, {"data": {"inbound": inbound}})
    inst = _instances.get(uuid)
    if inst is None:
        return Response(404, {"error": "not found"})
    return Response(200, {"data": {**inst, SPACE_KEY: inst.get("space")}})


def post(url=None, headers=None, data=None, timeout=None, **kwargs):
    uuid, _, query = _parse(url)
    body = _expand(json.loads(data)) if data else {}
    _log({"method": "POST", "uuid": uuid, "space": query.get("space"), "body": body})
    if uuid in _instances:
        return Response(409, {"error": "conflict"})
    _instances[uuid] = {"@id": KG_PREFIX + uuid, **body, "space": query.get("space")}
    return Response(200, {"data": _instances[uuid]})


def patch(url=None, headers=None, data=None, timeout=None, **kwargs):
    uuid, _, query = _parse(url)
    body = _expand(json.loads(data)) if data else {}
    _log({"method": "PATCH", "uuid": uuid, "space": query.get("space"), "body": body})
    if uuid in _state["goneOnPatch"]:
        _state["goneOnPatch"].remove(uuid)
        _instances.pop(uuid, None)
    inst = _instances.get(uuid)
    if inst is None:
        return Response(404, {"error": "not found"})
    inst.update(body)
    for k in [k for k, v in body.items() if v is None]:   # a property sent as null is removed (as the KG does)
        inst.pop(k, None)
    return Response(200, {"data": inst})


def delete(url=None, headers=None, timeout=None, **kwargs):
    uuid, _, query = _parse(url)
    _log({"method": "DELETE", "uuid": uuid, "space": query.get("space")})
    if _instances.pop(uuid, None) is None:
        return Response(404, {"error": "not found"})
    return Response(200, {})
