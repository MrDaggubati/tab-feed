// Edit this list to change themes. First match wins, top to bottom.
// "hosts": matched against the end of the hostname (github.com matches gist.github.com).
// "words": matched against the lowercase page title and URL.
const CATEGORIES = [
  { name: "Code & Repos",
    hosts: ["github.com", "gitlab.com", "codeberg.org", "gitea.io"], words: [] },
  { name: "Kubernetes & Platform",
    hosts: ["kubernetes.io", "cilium.io", "backstage.io", "cncf.io", "argoproj.io",
            "fluxcd.io", "cdktn.io", "terraform.io", "opentofu.org", "helm.sh", "iximiuz.com"],
    words: ["kubernetes", "k8s", "gitops", "platform", "terraform", "helm", "argo", "flux"] },
  { name: "AI & ML",
    hosts: ["huggingface.co", "openai.com", "anthropic.com", "nvidia.com", "ollama.com"],
    words: ["llm", "agent", "machine learning", "rag", "gpu", "model", "grpo", "ai "] },
  { name: "Engineering Blogs & Radar",
    hosts: ["engineering.zalando.com", "opensource.zalando.com", "netflixtechblog.com",
            "medium.com", "dev.to", "substack.com"],
    words: ["engineering", "tech radar", "blog"] },
  { name: "Docs & Reference",
    hosts: ["readthedocs.io", "docs.rs", "developer.mozilla.org", "wikipedia.org"],
    words: ["docs", "documentation", "reference", "tutorial", "guide"] },
  { name: "Video", hosts: ["youtube.com", "youtu.be", "vimeo.com"], words: [] },
  { name: "Self-hosted & Local",
    hosts: ["localhost"], words: [], privateIp: true },
  { name: "Business & Partners",
    hosts: ["linkedin.com", "malt.nl", "litmus.io"], words: [] }
];
const FALLBACK_CATEGORY = "Other";
