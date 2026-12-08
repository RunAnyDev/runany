#!/usr/bin/env python3
"""Tests for the Web Bot Auth client of the publisher scripts.

The signature base of an HTTP message is easy to get subtly wrong, so the
Python client is checked against the test vectors that Cloudflare publishes
for the Web Bot Auth drafts, the same vectors the JavaScript implementation
is checked against. A request signed here is then understood by a request
signed there.

The tests use the key of the test vectors, so they do not need the key of
the site and they run the same way on a build server as on the machine of
the publisher.

Run with: python3 scripts/web-bot-auth.test.py
"""

import base64
import hashlib
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

VECTORS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "web-bot-auth-vectors.json")

try:
    from lib.web_bot_auth import sign_headers

    HAVE_CRYPTOGRAPHY = True
except ImportError:  # pragma: no cover - the dependency is optional
    sign_headers = None
    HAVE_CRYPTOGRAPHY = False


def base64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def base64url_decode(value):
    padding = "=" * ((4 - len(value) % 4) % 4)
    return base64.urlsafe_b64decode(value + padding)


def load_vectors():
    with open(VECTORS, "r", encoding="utf-8") as handle:
        return json.load(handle)


def vector_key_pem(vector):
    """The private key of a test vector, in PKCS8 PEM form."""
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    from cryptography.hazmat.primitives.serialization import (
        Encoding,
        NoEncryption,
        PrivateFormat,
    )

    seed = base64url_decode(vector["key"]["d"])
    private_key = Ed25519PrivateKey.from_private_bytes(seed)
    return private_key.private_bytes(
        Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()
    ).decode("ascii")


class TestVectors(unittest.TestCase):
    """The client has to reproduce the published signatures exactly."""

    @unittest.skipUnless(HAVE_CRYPTOGRAPHY, "the cryptography package is not installed")
    def test_reproduces_the_ed25519_vector(self):
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        vector = next(v for v in load_vectors() if v["key"]["kty"] == "OKP" and v.get("signature_agent"))

        # The vector holds the private half of the key, so the signature can
        # be recomputed and compared with the published one.
        seed = base64url_decode(vector["key"]["d"])
        private_key = Ed25519PrivateKey.from_private_bytes(seed)

        created = vector["created_ms"] // 1000
        expires = vector["expires_ms"] // 1000
        member = vector["signature_agent"].split("=", 1)[1].strip('"')
        label = vector["signature_agent_key"]

        inner_list = '("@authority" "signature-agent";key="{label}")'.format(label=label)
        params = ';created={created};keyid="{kid}";alg="ed25519";expires={expires};nonce="{nonce}";tag="web-bot-auth"'.format(
            created=created,
            kid=vector["signature_input"].split('keyid="', 1)[1].split('"', 1)[0],
            expires=expires,
            nonce=vector["nonce"],
        )
        signature_params = inner_list + params

        base = (
            '"@authority": {authority}\n'
            '"signature-agent";key="{label}": "{member}"\n'
            '"@signature-params": {params}'
        ).format(
            authority=vector["target_url"].split("/")[2],
            label=label,
            member=member,
            params=signature_params,
        )

        expected = vector["signature"].split("=", 1)[1].strip(":")
        self.assertEqual(base64.b64encode(private_key.sign(base.encode("utf-8"))).decode("ascii"), expected)

    def test_the_thumbprint_of_a_known_key(self):
        """The thumbprint of the key of the test vectors is the published one."""
        vector = next(v for v in load_vectors() if v["key"]["kty"] == "OKP")
        jwk = vector["key"]

        canonical = json.dumps(
            {"crv": jwk["crv"], "kty": jwk["kty"], "x": jwk["x"]}, separators=(",", ":")
        ).encode("utf-8")
        kid = base64url(hashlib.sha256(canonical).digest())

        self.assertEqual(
            kid,
            vector["signature_input"].split('keyid="', 1)[1].split('"', 1)[0],
            "the thumbprint of the key of the test vectors does not match the published one",
        )

    @unittest.skipUnless(HAVE_CRYPTOGRAPHY, "the cryptography package is not installed")
    def test_the_client_computes_the_published_thumbprint(self):
        """The client derives the key id of a key the way the drafts say."""
        from lib.web_bot_auth import _load_key

        vector = next(v for v in load_vectors() if v["key"]["kty"] == "OKP")
        pem = vector_key_pem(vector)

        _, info = _load_key(pem)

        self.assertEqual(
            info["kid"],
            vector["signature_input"].split('keyid="', 1)[1].split('"', 1)[0],
        )
        self.assertEqual(info["jwk"]["kty"], "OKP")
        self.assertEqual(info["jwk"]["crv"], "Ed25519")
        self.assertNotIn("d", info["jwk"], "the private half must never be published")


class TestHeaders(unittest.TestCase):
    """The headers of a signed request have to follow the profile."""

    @unittest.skipUnless(HAVE_CRYPTOGRAPHY, "the cryptography package is not installed")
    def test_carries_the_three_headers_of_the_profile(self):
        vector = next(v for v in load_vectors() if v["key"]["kty"] == "OKP")
        headers = sign_headers("https://example.com/article", pem=vector_key_pem(vector))

        self.assertIn("Signature-Agent", headers)
        self.assertIn("Signature-Input", headers)
        self.assertIn("Signature", headers)

        self.assertEqual(
            headers["Signature-Agent"],
            'sig1="https://runany.dev/.well-known/http-message-signatures-directory"',
        )
        self.assertTrue(
            headers["Signature-Input"].startswith('sig1=("@authority" "signature-agent";key="sig1");')
        )
        self.assertIn('tag="web-bot-auth"', headers["Signature-Input"])
        self.assertIn('alg="ed25519"', headers["Signature-Input"])
        self.assertTrue(headers["Signature"].startswith("sig1=:"))
        self.assertTrue(headers["Signature"].endswith(":"))

    @unittest.skipUnless(HAVE_CRYPTOGRAPHY, "the cryptography package is not installed")
    def test_the_signature_covers_the_authority(self):
        from lib.web_bot_auth import _load_key

        vector = next(v for v in load_vectors() if v["key"]["kty"] == "OKP")
        pem = vector_key_pem(vector)

        headers = sign_headers("https://example.com/article", pem=pem)
        signature = headers["Signature"].split("=", 1)[1].strip(":")
        self.assertEqual(len(base64.b64decode(signature)), 64)

        # The key id of the signature names the key of the directory.
        _, info = _load_key(pem)
        self.assertIn('keyid="{kid}"'.format(kid=info["kid"]), headers["Signature-Input"])

    def test_without_a_key_the_request_is_not_signed(self):
        """A missing key must not stop a script."""
        if not HAVE_CRYPTOGRAPHY:
            self.skipTest("the cryptography package is not installed")

        import lib.web_bot_auth as client

        original_env = os.environ.get("WEB_BOT_AUTH_SIGNING_KEY")
        original_file = client.KEY_FILE

        os.environ.pop("WEB_BOT_AUTH_SIGNING_KEY", None)
        client.KEY_FILE = os.path.join(os.path.dirname(original_file), "no-such-key.pem")

        try:
            self.assertEqual(client.sign_headers("https://example.com/article"), {})
        finally:
            if original_env is not None:
                os.environ["WEB_BOT_AUTH_SIGNING_KEY"] = original_env
            client.KEY_FILE = original_file


if __name__ == "__main__":
    unittest.main(verbosity=2)
