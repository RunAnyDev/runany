"""Web Bot Auth for the publisher scripts.

The publisher sends requests to other sites: it reads the GitHub trending
page, it asks the Hacker News search API for stories and it probes a product
site for its social card. Those requests are automated traffic, and Web Bot
Auth lets the site that receives them check that they really came from
runany.dev instead of from somebody who copied a user agent.

The signature is sent with the three headers of the profile:

  Signature-Agent   points the verifier at the key directory
  Signature-Input   lists the covered components and the parameters
  Signature         holds the signature itself

This module is the Python counterpart of scripts/lib/signed-fetch.mjs. Both
follow the same profile, and both are checked against the test vectors of the
working group, so a request signed here is understood by a request signed
there.

The private key is read from the WEB_BOT_AUTH_SIGNING_KEY environment
variable, or from ~/.runany/web-bot-auth-signing-key.pem, which is where the
key lives next to the key of the authorization server. When no key is
available the request is sent unsigned, because a missing key must not stop
the publisher.
"""

import base64
import hashlib
import json
import os
import time
import urllib.parse

AGENT_ORIGIN = "https://runany.dev"
DIRECTORY_PATH = "/.well-known/http-message-signatures-directory"
DIRECTORY_URL = AGENT_ORIGIN + DIRECTORY_PATH

LABEL = "sig1"
ALGORITHM = "ed25519"
VALIDITY_SECONDS = 300
NONCE_BYTES = 64

KEY_FILE = os.path.join(os.path.expanduser("~"), ".runany", "web-bot-auth-signing-key.pem")

# The loaded keys, by the PEM they came from.
_key_cache = {}


def load_signing_key():
    """The private key of this site, if it is available.

    Returns the key in PKCS8 PEM form, or None when there is none.
    """
    from_env = os.environ.get("WEB_BOT_AUTH_SIGNING_KEY")
    if from_env:
        return from_env

    if os.path.exists(KEY_FILE):
        with open(KEY_FILE, "r", encoding="utf-8") as handle:
            return handle.read()

    return None


def _derive_key(pem):
    """Load a key and derive the public half and the key id."""
    from cryptography.hazmat.primitives.serialization import (
        Encoding,
        PublicFormat,
        load_pem_private_key,
    )

    private_key = load_pem_private_key(pem.encode("utf-8"), password=None)
    public_bytes = private_key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)

    jwk = {
        "kty": "OKP",
        "crv": "Ed25519",
        "x": base64.urlsafe_b64encode(public_bytes).rstrip(b"=").decode("ascii"),
    }

    # RFC 8038 thumbprint: the SHA-256 of the canonical JSON of the key. The
    # canonical form holds the members in lexicographic order, so it is
    # crv, kty and x, not the order the key set uses.
    canonical = json.dumps(
        {"crv": jwk["crv"], "kty": jwk["kty"], "x": jwk["x"]}, separators=(",", ":")
    ).encode("utf-8")
    kid = base64.urlsafe_b64encode(hashlib.sha256(canonical).digest()).rstrip(b"=").decode("ascii")

    return private_key, {"jwk": jwk, "kid": kid}


def _load_key(pem=None):
    """The key to sign with, and what a verifier needs to check the signature.

    Without a key of its own the site sends unsigned requests, so this returns
    (None, None) rather than raising.
    """
    if pem is None:
        pem = load_signing_key()
    if not pem:
        return None, None

    cached = _key_cache.get(pem)
    if cached is None:
        cached = _derive_key(pem)
        _key_cache[pem] = cached

    return cached


def sign_headers(url, method="GET", label=LABEL, directory=DIRECTORY_URL, validity=VALIDITY_SECONDS, pem=None):
    """The Web Bot Auth headers of a request.

    The covered components are the authority of the target and the
    Signature-Agent header, so the signature is bound to the host that is
    called and to the key directory the verifier will use.

    Returns an empty dict when there is no key, so that a missing key never
    stops a script.
    """
    private_key, info = _load_key(pem)
    if private_key is None:
        return {}

    created = int(time.time())
    expires = created + validity
    nonce = base64.urlsafe_b64encode(os.urandom(NONCE_BYTES)).rstrip(b"=").decode("ascii")

    authority = urllib.parse.urlsplit(url).netloc
    agent_header = '{label}="{directory}"'.format(label=label, directory=directory)

    signature_params = (
        '("@authority" "signature-agent";key="{label}")'
        ";created={created}"
        ';keyid="{kid}"'
        ';alg="{algorithm}"'
        ";expires={expires}"
        ';nonce="{nonce}"'
        ';tag="web-bot-auth"'
    ).format(
        label=label,
        created=created,
        kid=info["kid"],
        algorithm=ALGORITHM,
        expires=expires,
        nonce=nonce,
    )

    signature_base = (
        '"@authority": {authority}\n'
        '"signature-agent";key="{label}": "{directory}"\n'
        '"@signature-params": {params}'
    ).format(authority=authority, label=label, directory=directory, params=signature_params)

    signature = base64.b64encode(private_key.sign(signature_base.encode("utf-8"))).decode("ascii")

    return {
        "Signature-Agent": agent_header,
        "Signature-Input": "{label}={params}".format(label=label, params=signature_params),
        "Signature": "{label}=:{signature}:".format(label=label, signature=signature),
    }
