# AWS Builder Center Project Submission Draft — Handoff Board

**Competition:** AWS Amplify Your Ideas Competition  
**Category / Tag:** `#workplace-efficiency`  
**Author:** Minda Shewangizaw  

## Project Title
Handoff Board

## Short Tagline
Deterministic GPU cluster incident grouping and next-shift handoff briefs on AWS Amplify Gen 3.

## Summary
Handoff Board eliminates the manual shift-change scramble for HPC and AI GPU cluster operators. Built on AWS Amplify Gen 3 (static CDN hosting + managed PostgreSQL 17 + PostgREST Data API + email/password auth + strict Row-Level Security), it correlates raw InfiniBand leaf switch flaps, NVIDIA XID faults, rack thermal/power anomalies, and NCCL collective hangs into a deterministic, SLA-ranked incident queue and an auto-compiled Next-Shift Handoff Brief ready to copy as Markdown or download as JSON. Judges can explore the live 48-node / 384-GPU H100 cluster immediately with no login required and trigger live incident simulations in the browser.

## Required Links
- **Live Production App:** https://handoff-board.amplify.app
- **Public GitHub Repository (MIT):** https://github.com/mshew001/handoff-board
- **Demo Video (YouTube):** https://youtu.be/CxP_yxdqVTs
- **Builder Center Article:** [Builder Center Article URL]

## Amplify Your Ideas Submission Checklist
- [x] Deployed live on AWS Amplify Gen 3 production (`https://handoff-board.amplify.app`, `us-east-2`)
- [x] Real managed PostgreSQL 17 backend verified (`/health` 200, 6/6 `anon` reads 200, `anon` POST/PATCH/DELETE blocked with HTTP 401)
- [x] Zero-login interactive demo mode + live incident simulation for judges
- [x] Public GitHub repository with MIT license (`Copyright (c) 2026 Minda Shewangizaw`) and clean README
- [x] AWS Agent Toolkit `aws-amplify` (v3) skill installed and proof archived in `docs/agent-toolkit-proof/`
- [x] Builder Center article drafted (> 500 words, includes `#workplace-efficiency`, live URL, GitHub URL, cost breakdown, screenshots)
- [x] Demo video recorded (< 3 minutes, `2:46`, states built for the AWS Amplify your Ideas Competition, live production walkthrough)
- [ ] Upload demo video to YouTube (Public, description starting with `#AWSAmplifyCompetition`) — *pending Mike's approval*
- [ ] Publish Builder Center article with final YouTube URL — *pending Mike's approval*
- [ ] Submit official hackathon project entry — *pending Mike's approval*
