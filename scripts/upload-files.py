#!/usr/bin/env python3
"""Upload local images, videos and other files (audio, PDFs) to a store's Files, then print the reference for each.

Usage: python3 scripts/upload-files.py --store acme-store.myshopify.com file1.jpg file2.mp4 ...

Needs a `shopify store auth` session with write_files. Each file goes through
stagedUploadsCreate, a direct upload, then fileCreate, and is polled until READY.
A file that fails is reported and never printed as uploaded.
Output: one JSON line per file, {"local", "status", "ref"}, where ref is the value an
image_picker (shopify://shop_images/<name>) or video (shopify://files/videos/<name>) setting takes,
or for any other file (audio, PDF) its Files CDN url. Shopify names a file by its real type, so a
JPEG saved as x.png comes back as x.jpg: the line then carries a "note", and the ref is what to use.
"""
import argparse, json, mimetypes, os, shutil, subprocess, sys, time


def shopify_cmd():
    """The Shopify CLI as a command list. On Windows it is shopify.cmd, which cannot take a
    GraphQL query as an argument safely through cmd.exe, so its own run.js runs through node."""
    if os.name != "nt":
        return ["shopify"]
    shim = shutil.which("shopify")
    for base in filter(None, [shim and os.path.dirname(shim), os.environ.get("APPDATA") and os.path.join(os.environ["APPDATA"], "npm")]):
        run_js = os.path.join(base, "node_modules", "@shopify", "cli", "bin", "run.js")
        if os.path.exists(run_js):
            return [shutil.which("node") or "node", run_js]
    return [shim or "shopify"]


def execute(store, query, variables=None, mutation=False):
    cmd = shopify_cmd() + ["store", "execute", "--store", store, "--json", "--query", query]
    if variables is not None:
        cmd += ["--variables", json.dumps(variables)]
    if mutation:
        cmd.append("--allow-mutations")
    out = subprocess.run(cmd, capture_output=True, text=True)
    text = out.stdout.strip()
    start = text.find("{")
    if out.returncode != 0 or start < 0:
        raise RuntimeError(f"store execute failed: {out.stderr.strip()[:400] or text[:400]}")
    result = json.loads(text[start:])
    # Shopify CLI 5.0 wraps the GraphQL data as {"data": ..., "extensions": ...}; 4.x printed the data itself.
    if isinstance(result, dict) and "data" in result and set(result) <= {"data", "extensions"}:
        return result["data"] or {}
    return result


STAGED = """mutation($input: [StagedUploadInput!]!) { stagedUploadsCreate(input: $input) {
  stagedTargets { url resourceUrl parameters { name value } } userErrors { field message } } }"""
CREATE = """mutation($files: [FileCreateInput!]!) { fileCreate(files: $files) {
  files { id fileStatus alt } userErrors { field message } } }"""
STATUS = """query($id: ID!) { node(id: $id) { ... on MediaImage { fileStatus image { url } }
  ... on Video { fileStatus filename sources { url } } ... on GenericFile { fileStatus url } } }"""


def file_kind(name):
    """The MIME type and the Files type (IMAGE, VIDEO or FILE) for stagedUploadsCreate and fileCreate."""
    mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    if mime.startswith("image/"):
        return mime, "IMAGE"
    if mime.startswith("video/"):
        return mime, "VIDEO"
    return mime, "FILE"


def ready_ref(resource, name, node):
    """The reference for a READY file, or None when Shopify gave no url for a generic file."""
    if resource == "VIDEO":
        return "shopify://files/videos/" + (node.get("filename") or name)
    if resource == "FILE":
        return node.get("url") or None
    url = (node.get("image") or {}).get("url", "")
    fname = url.split("/files/")[-1].split("?")[0] if "/files/" in url else name
    return "shopify://shop_images/" + fname


def rename_note(local, ref):
    named = ref.split("?")[0].rsplit("/", 1)[-1]
    if named == local:
        return None
    return f"Shopify named {local} as {named} (by its real type or an existing name); use the ref, not the local name"


def upload(store, path, alt):
    name = os.path.basename(path)
    mime, resource = file_kind(name)
    size = os.path.getsize(path)
    staged = execute(store, STAGED, {"input": [{"filename": name, "mimeType": mime, "resource": resource,
                                                "fileSize": str(size), "httpMethod": "POST"}]}, mutation=True)
    s = staged["stagedUploadsCreate"]
    if s["userErrors"]:
        raise RuntimeError(f"staged upload: {s['userErrors']}")
    t = s["stagedTargets"][0]
    form = []
    for p in t["parameters"]:
        form += ["-F", f"{p['name']}={p['value']}"]
    up = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "-X", "POST", t["url"], *form,
                         "-F", f"file=@{path};type={mime}"], capture_output=True, text=True)
    if not up.stdout.startswith("2"):
        raise RuntimeError(f"upload to staging returned HTTP {up.stdout}")
    created = execute(store, CREATE, {"files": [{"originalSource": t["resourceUrl"], "alt": alt,
                                                  "contentType": resource}]}, mutation=True)
    c = created["fileCreate"]
    if c["userErrors"]:
        raise RuntimeError(f"fileCreate: {c['userErrors']}")
    fid = c["files"][0]["id"]
    ready = False
    for _ in range(60):
        node = execute(store, STATUS, {"id": fid})["node"] or {}
        status = node.get("fileStatus")
        if status == "READY":
            ready = True
            ref = ready_ref(resource, name, node)
            if ref:
                return fid, ref
        if status == "FAILED":
            raise RuntimeError("Shopify marked the file FAILED")
        time.sleep(3)
    if ready:
        raise RuntimeError(f"{fid} is READY in Files but Shopify gave no url after 3 minutes; it is uploaded, so do not upload it again: copy its url from Content > Files")
    raise RuntimeError("file never became READY (still processing after 3 minutes)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--store", required=True)
    ap.add_argument("--alts", help="JSON map of basename to alt text", default="{}")
    ap.add_argument("files", nargs="+")
    a = ap.parse_args()
    for name in ("--store", "--alts"):
        given = [x for x in sys.argv[1:] if x == name or x.startswith(name + "=")]
        if len(given) > 1:
            sys.exit(f"{name} was given {len(given)} times, but it takes one value. Give it once. Nothing was uploaded.")
    alts = json.loads(a.alts)
    bad = 0
    for f in a.files:
        try:
            fid, ref = upload(a.store, f, alts.get(os.path.basename(f), ""))
            line = {"local": os.path.basename(f), "status": "ok", "id": fid, "ref": ref}
            note = rename_note(line["local"], ref)
            if note:
                line["note"] = note
            print(json.dumps(line), flush=True)
        except Exception as e:
            bad += 1
            print(json.dumps({"local": os.path.basename(f), "status": "FAILED", "error": str(e)[:300]}), flush=True)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
