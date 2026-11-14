---
name: Netcash validation safety
description: SOAP protocol authority, conservative authentication cooldown and read-only rollout boundaries.
---

Use Netcash's live WSDL to resolve spelling, namespaces and binding differences; the uploaded rules are a paraphrased reference, not an exact wire contract.

**Why:** The reference calls ID validation `ValidateID`, but the WSDL spells the operation `ValidateId`. Partner key validation uses SOAP 1.2/WS-Addressing while the validation service exposes SOAP 1.1.

**How to apply:** Verify SOAP fixtures against the service contract before adding methods. Do not infer REST endpoints from operation names.

Keep this rollout read-only. Key validation is explicit or on demand before validation calls, not automatic on application startup or user login. Use a persistent conservative cooldown after an unsuccessful or uncertain credential-bearing request.

**Why:** The user authorised the connection and validation layer with collection submissions disabled. Netcash locks accounts after repeated invalid attempts; a transport timeout does not establish whether the provider processed a request.

**How to apply:** Do not introduce automatic retries or live credential probes as verification. Login-wide/background validation, collection submission and mandates require separately scoped work. CDV and ID-format checks must not be described as ownership or identity verification.

AVS is separately authorised per enquiry, not enabled by a CDV pass or a collection flag. Merchant service enablement and tariffs require operator confirmation from Netcash; public documentation cannot establish merchant-specific entitlements or prices.

**Why:** Netcash warns that unsupported-bank enquiries may still incur charges. Its WSDL returns typed AVS results, whereas the documentation illustrates a different XML wrapper; use the WSDL for transport and treat successful enquiry codes separately from individual bank findings.

**How to apply:** Keep AVS independent of legacy provider locks and collection commissioning. Require the Risk Reports key and explicit per-enquiry consent/charge confirmation. Preserve unavailable outcomes and avoid live probes during automated tests.
