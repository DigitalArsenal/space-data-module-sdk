// Go 1.26 standard-library cross-check for test/pqc-module-sdk.e2e.mjs
// (DigitalArsenal/spacedatanetwork-stack#1628).
//
// Reads one JSON request on stdin and writes one JSON answer on stdout, using
// only crypto/mlkem, crypto/ecdh, crypto/sha3 and crypto/hpke
// (hpke.MLKEM768X25519(), X-Wing). Go orders the hybrid public key and
// ciphertext ML-KEM FIRST; SDS v1.318.0 $ENC / $KMF order them X25519 first,
// so the caller converts.
package main

import (
	"bytes"
	"crypto/ecdh"
	"crypto/hpke"
	"crypto/mlkem"
	"crypto/sha3"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
)

type request struct {
	MlKemSeed        string `json:"mlKemSeed"`        // 64 B d || z (hybrid seed bytes 32..96)
	X25519Private    string `json:"x25519Private"`    // 32 B (hybrid seed bytes 0..32)
	HybridCiphertext string `json:"hybridCiphertext"` // Go order: ML-KEM ct (1088) || X25519 eph pk (32)
	HpkeInfo         string `json:"hpkeInfo"`
	ExportContext    string `json:"exportContext"`
}

type answer struct {
	GoVersion            string `json:"goVersion"`
	HybridPublicKey      string `json:"hybridPublicKey"`   // Go order
	XWingSharedSecret    string `json:"xwingSharedSecret"` // the X-Wing combiner over the caller's ciphertext
	RecipientExport      string `json:"recipientExport"`   // hpke.NewRecipient over the caller's ciphertext
	SenderEnc            string `json:"senderEnc"`         // hpke.NewSender to the same key, Go order
	SenderExport         string `json:"senderExport"`
	SenderRecipientMatch bool   `json:"senderRecipientMatch"`
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func unhex(s string) []byte {
	b, err := hex.DecodeString(s)
	must(err)
	return b
}

func main() {
	var req request
	must(json.NewDecoder(os.Stdin).Decode(&req))

	dk, err := mlkem.NewDecapsulationKey768(unhex(req.MlKemSeed))
	must(err)
	xsk, err := ecdh.X25519().NewPrivateKey(unhex(req.X25519Private))
	must(err)
	priv, err := hpke.NewHybridPrivateKey(dk, xsk)
	must(err)
	if priv.KEM().ID() != hpke.MLKEM768X25519().ID() {
		must(fmt.Errorf("hybrid key is not MLKEM768X25519"))
	}
	pubBytes := priv.PublicKey().Bytes()

	// The X-Wing combiner from the primitives, over the caller's ciphertext:
	// SHA3-256(ss_M || ss_X || ct_X || pk_X || "\.//^\").
	ct := unhex(req.HybridCiphertext)
	if len(ct) != mlkem.CiphertextSize768+32 {
		must(fmt.Errorf("hybrid ciphertext is %d bytes", len(ct)))
	}
	ctM, ctX := ct[:mlkem.CiphertextSize768], ct[mlkem.CiphertextSize768:]
	ssM, err := dk.Decapsulate(ctM)
	must(err)
	eph, err := ecdh.X25519().NewPublicKey(ctX)
	must(err)
	ssX, err := xsk.ECDH(eph)
	must(err)
	h := sha3.New256()
	h.Write(ssM)
	h.Write(ssX)
	h.Write(ctX)
	h.Write(xsk.PublicKey().Bytes())
	h.Write([]byte(`\./` + `/^\`))
	xwing := h.Sum(nil)

	info := []byte(req.HpkeInfo)
	r, err := hpke.NewRecipient(ct, priv, hpke.HKDFSHA256(), hpke.ExportOnly(), info)
	must(err)
	recipientExport, err := r.Export(req.ExportContext, 32)
	must(err)
	pub, err := hpke.MLKEM768X25519().NewPublicKey(pubBytes)
	must(err)
	enc, s, err := hpke.NewSender(pub, hpke.HKDFSHA256(), hpke.ExportOnly(), info)
	must(err)
	senderExport, err := s.Export(req.ExportContext, 32)
	must(err)
	r2, err := hpke.NewRecipient(enc, priv, hpke.HKDFSHA256(), hpke.ExportOnly(), info)
	must(err)
	recipient2, err := r2.Export(req.ExportContext, 32)
	must(err)

	must(json.NewEncoder(os.Stdout).Encode(answer{
		GoVersion:            runtime.Version(),
		HybridPublicKey:      hex.EncodeToString(pubBytes),
		XWingSharedSecret:    hex.EncodeToString(xwing),
		RecipientExport:      hex.EncodeToString(recipientExport),
		SenderEnc:            hex.EncodeToString(enc),
		SenderExport:         hex.EncodeToString(senderExport),
		SenderRecipientMatch: bytes.Equal(senderExport, recipient2),
	}))
}
