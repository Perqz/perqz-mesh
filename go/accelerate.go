package mesh

import (
	"encoding/json"
	"strings"
)

// AcceleratorCapability mirrors @perqz/mesh-accelerate's signed capability payload.
type AcceleratorCapability struct {
	V            int            `json:"v"`
	Kind         string         `json:"kind"`
	Vendor       string         `json:"vendor"`
	Model        string         `json:"model"`
	Count        int            `json:"count"`
	MemoryMb     int            `json:"memoryMb"`
	Capabilities map[string]any `json:"capabilities,omitempty"`
	Signer       string         `json:"signer,omitempty"`
	Sig          string         `json:"sig,omitempty"`
}

// AcceleratorRequirement specifies renter-side matching criteria for an accelerated job.
type AcceleratorRequirement struct {
	Kind         string         `json:"kind"`
	MinMemoryMb  int            `json:"minMemoryMb,omitempty"`
	MinCount     int            `json:"minCount,omitempty"`
	Vendor       string         `json:"vendor,omitempty"`
	Model        string         `json:"model,omitempty"`
	Capabilities map[string]any `json:"capabilities,omitempty"`
}

// AccelMatch describes a peer offering at least one valid matching accelerator.
type AccelMatch struct {
	Peer         string
	NodeID       string
	PublicKey    string
	Accelerators []AcceleratorCapability
}

// MatchesAccelerator checks whether a capability satisfies a requirement.
func MatchesAccelerator(cap AcceleratorCapability, req AcceleratorRequirement) bool {
	if cap.Kind != req.Kind {
		return false
	}
	if req.MinMemoryMb > 0 && cap.MemoryMb < req.MinMemoryMb {
		return false
	}
	if req.MinCount > 0 && cap.Count < req.MinCount {
		return false
	}
	if req.Vendor != "" && !strings.EqualFold(cap.Vendor, req.Vendor) {
		return false
	}
	if req.Model != "" && !strings.Contains(strings.ToLower(cap.Model), strings.ToLower(req.Model)) {
		return false
	}
	for k, expected := range req.Capabilities {
		actual, ok := cap.Capabilities[k]
		if !ok {
			return false
		}
		if expNum, ok := toInt64(expected); ok {
			actNum, ok2 := toInt64(actual)
			if !ok2 || actNum < expNum {
				return false
			}
		} else if actual != expected {
			return false
		}
	}
	return true
}

// VerifyAcceleratorCapability checks canonical signature validity on a capability object.
func VerifyAcceleratorCapability(capObj map[string]any) bool {
	return VerifyObject(capObj)
}

// FindAccelerators queries peers' /v1/info and returns nodes with valid signed matching accelerators.
func (c *HTTPClient) FindAccelerators(req AcceleratorRequirement, skipBusy bool) []AccelMatch {
	var out []AccelMatch
	for _, peer := range c.Peers {
		var info struct {
			NodeID       string           `json:"nodeId"`
			PublicKey    string           `json:"publicKey"`
			AccelBusy    bool             `json:"accelBusy"`
			Accelerators []map[string]any `json:"accelerators"`
		}
		if err := c.jsonCall(peer, "GET", "/v1/info", nil, false, &info); err != nil {
			continue
		}
		if skipBusy && info.AccelBusy {
			continue
		}
		var matched []AcceleratorCapability
		for _, rawCap := range info.Accelerators {
			if !VerifyAcceleratorCapability(rawCap) {
				continue
			}
			if signer, _ := rawCap["signer"].(string); signer != info.PublicKey {
				continue
			}
			b, err := json.Marshal(rawCap)
			if err != nil {
				continue
			}
			var cap AcceleratorCapability
			if err := json.Unmarshal(b, &cap); err != nil {
				continue
			}
			if MatchesAccelerator(cap, req) {
				matched = append(matched, cap)
			}
		}
		if len(matched) > 0 {
			out = append(out, AccelMatch{
				Peer:         peer,
				NodeID:       info.NodeID,
				PublicKey:    info.PublicKey,
				Accelerators: matched,
			})
		}
	}
	return out
}
