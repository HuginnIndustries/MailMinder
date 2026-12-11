"use client"

import { useState, useEffect } from "react"
import Link from "next/link"
import { motion } from "framer-motion"
import {
  Check,
  ChevronRight,
  Menu,
  X,
  Moon,
  Sun,
  Inbox,
  FolderTree,
  Search,
  BarChart3,
  Shield,
  Mail,
  Sparkles,
  Lock,
  Server,
  Cpu,
  Archive,
  Trash2,
  Bot,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { useTheme } from "next-themes"

/**
 * A hand-built, theme-aware mock of the product (inbox + AI panel) for the
 * hero — a real picture of what MailMinder does instead of a placeholder.
 */
function HeroPreview() {
  const rows = [
    { sender: "GitHub", subject: "[mailminder] CI passed on main", category: "Updates", time: "09:12", unread: true },
    { sender: "Dana Whitfield", subject: "Q3 vendor contract — final redlines", category: "Work", time: "08:47", unread: true },
    { sender: "Riverside Utilities", subject: "Your September statement is ready", category: "Finance", time: "08:31", unread: false },
    { sender: "The Daily Byte", subject: "5 things in tech this morning", category: "Newsletters", time: "07:58", unread: false },
    { sender: "Marcus Lee", subject: "Re: Saturday ride — new route?", category: "Personal", time: "07:15", unread: false },
  ]
  const categoryColor: Record<string, string> = {
    Updates: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    Work: "bg-primary/15 text-primary",
    Finance: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    Newsletters: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    Personal: "bg-fuchsia-500/15 text-fuchsia-600 dark:text-fuchsia-400",
  }
  return (
    <div className="text-left select-none" aria-hidden>
      {/* window chrome */}
      <div className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-red-400/80" />
        <span className="size-2.5 rounded-full bg-amber-400/80" />
        <span className="size-2.5 rounded-full bg-emerald-400/80" />
        <span className="ml-3 text-xs text-muted-foreground">MailMinder — Inbox</span>
        <span className="ml-auto hidden sm:flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="size-1.5 rounded-full bg-emerald-500" /> local model: qwen2.5-7b · llama.cpp
        </span>
      </div>
      <div className="grid grid-cols-[auto_1fr] md:grid-cols-[150px_1fr_290px]">
        {/* sidebar */}
        <div className="hidden sm:block border-r border-border/60 p-3 text-xs space-y-1 bg-muted/20">
          <div className="flex items-center gap-2 rounded-md bg-primary/10 px-2 py-1.5 font-medium text-primary">
            <Inbox className="size-3.5" /> Inbox
            <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">7</span>
          </div>
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
            <Archive className="size-3.5" /> Archive
          </div>
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
            <Trash2 className="size-3.5" /> Trash
          </div>
          <div className="pt-2 mt-2 border-t border-border/60 flex items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
            <Bot className="size-3.5" /> AI Agent
          </div>
          <div className="flex items-center gap-2 rounded-md px-2 py-1.5 text-muted-foreground">
            <BarChart3 className="size-3.5" /> Analytics
          </div>
        </div>
        {/* message list */}
        <div className="divide-y divide-border/60">
          {rows.map((row) => (
            <div key={row.subject} className="flex items-center gap-3 px-4 py-2.5">
              <span className={`size-1.5 shrink-0 rounded-full ${row.unread ? "bg-primary" : "bg-transparent"}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className={`truncate text-xs ${row.unread ? "font-semibold" : "font-medium text-muted-foreground"}`}>
                    {row.sender}
                  </span>
                  <span className="ml-auto shrink-0 text-[10px] tabular-nums text-muted-foreground">{row.time}</span>
                </div>
                <p className={`truncate text-xs ${row.unread ? "" : "text-muted-foreground"}`}>{row.subject}</p>
              </div>
              <span className={`hidden sm:inline-flex shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${categoryColor[row.category]}`}>
                {row.category}
              </span>
            </div>
          ))}
        </div>
        {/* AI panel */}
        <div className="hidden md:flex flex-col gap-3 border-l border-border/60 bg-muted/20 p-3">
          <div className="rounded-lg border border-border/60 bg-background p-3">
            <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold">
              <Sparkles className="size-3 text-primary" /> AI summary
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              Dana sent the final contract redlines. Two changes need your sign-off: the payment
              schedule moved to net-30, and the SLA penalty clause was softened.
            </p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background p-3">
            <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold">
              <Bot className="size-3 text-primary" /> Agent
            </p>
            <p className="text-[11px] leading-relaxed text-muted-foreground mb-2">
              Found 12 stale newsletters older than 30 days. Archive them?
            </p>
            <div className="flex gap-1.5">
              <span className="rounded-full bg-primary px-2.5 py-1 text-[10px] font-medium text-primary-foreground">
                Allow
              </span>
              <span className="rounded-full border border-border px-2.5 py-1 text-[10px] font-medium text-muted-foreground">
                Deny
              </span>
            </div>
          </div>
          <p className="mt-auto text-center text-[10px] text-muted-foreground">
            Every destructive action needs your approval
          </p>
        </div>
      </div>
    </div>
  )
}

export default function LandingPage() {
  const [isScrolled, setIsScrolled] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setMounted(true)
    const handleScroll = () => {
      if (window.scrollY > 10) {
        setIsScrolled(true)
      } else {
        setIsScrolled(false)
      }
    }

    window.addEventListener("scroll", handleScroll)
    return () => window.removeEventListener("scroll", handleScroll)
  }, [])

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark")
  }

  const container = {
    hidden: { opacity: 0 },
    show: {
      opacity: 1,
      transition: {
        staggerChildren: 0.1,
      },
    },
  }

  const item = {
    hidden: { opacity: 0, y: 20 },
    show: { opacity: 1, y: 0 },
  }

  const features = [
    {
      title: "Smart Inbox Cleaning",
      description: "Automatically identify and remove clutter, spam, and low-priority emails to keep your inbox tidy.",
      icon: <Inbox className="size-5" />,
    },
    {
      title: "Intelligent Categorization",
      description: "AI-powered sorting that organizes emails into customizable categories for easy access.",
      icon: <FolderTree className="size-5" />,
    },
    {
      title: "Email Summarization",
      description:
        "Get concise summaries of long emails so you can quickly understand the content without reading everything.",
      icon: <Search className="size-5" />,
    },
    {
      title: "Analytics Dashboard",
      description: "Visualize your email patterns, response times, and productivity metrics in an intuitive dashboard.",
      icon: <BarChart3 className="size-5" />,
    },
    {
      title: "Complete Privacy",
      description:
        "Your data never leaves your machine. All processing happens locally for maximum security and privacy.",
      icon: <Lock className="size-5" />,
    },
    {
      title: "Bring Your Own AI",
      description:
        "Run models on your own hardware with the built-in llama.cpp server — download them from Hugging Face in one click — or point MailMinder at Ollama, LM Studio, or any OpenAI-compatible API.",
      icon: <Cpu className="size-5" />,
    },
  ]

  const benefits = [
    {
      title: "Complete Data Privacy",
      description:
        "Your emails never leave your machine. All AI processing can happen locally, ensuring maximum privacy and security.",
      icon: <Lock className="size-5" />,
    },
    {
      title: "Free and Open Source",
      description: "Apache-2.0 licensed. No subscriptions, no license keys, no accounts — read the code, run it, change it.",
      icon: <Shield className="size-5" />,
    },
    {
      title: "Full Control",
      description:
        "Install on your own hardware and customize to your needs. You control every aspect of your email management.",
      icon: <Server className="size-5" />,
    },
    {
      title: "Your Model, Your Choice",
      description:
        "Use the built-in llama.cpp runtime, Ollama, LM Studio, or any OpenAI-compatible endpoint — and switch any time in Settings.",
      icon: <Cpu className="size-5" />,
    },
  ]

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <header
        className={`sticky top-0 z-50 w-full backdrop-blur-lg transition-all duration-300 ${isScrolled ? "bg-background/80 shadow-sm" : "bg-transparent"}`}
      >
        <div className="container flex h-16 items-center justify-between">
          <div className="flex items-center gap-2 font-bold">
            <div className="size-8 rounded-lg bg-gradient-to-br from-primary to-primary/70 flex items-center justify-center text-primary-foreground">
              <Mail className="size-4" />
            </div>
            <span>MailMinder</span>
          </div>
          <nav className="hidden md:flex gap-8">
            <Link
              href="#features"
              className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Features
            </Link>
            <Link
              href="#benefits"
              className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              Benefits
            </Link>
            <Link
              href="#faq"
              className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              FAQ
            </Link>
          </nav>
          <div className="hidden md:flex gap-4 items-center">
            <Button variant="ghost" size="icon" onClick={toggleTheme} className="rounded-full">
              {mounted && theme === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
              <span className="sr-only">Toggle theme</span>
            </Button>
            <Link
              href="/app"
              className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Open the App
              <ChevronRight className="ml-1 size-4" />
            </Link>
          </div>
          <div className="flex items-center gap-4 md:hidden">
            <Button variant="ghost" size="icon" onClick={toggleTheme} className="rounded-full">
              {mounted && theme === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
            </Button>
            <Button variant="ghost" size="icon" onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
              {mobileMenuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
              <span className="sr-only">Toggle menu</span>
            </Button>
          </div>
        </div>
        {/* Mobile menu */}
        {mobileMenuOpen && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="md:hidden absolute top-16 inset-x-0 bg-background/95 backdrop-blur-lg border-b"
          >
            <div className="container py-4 flex flex-col gap-4">
              <Link href="#features" className="py-2 text-sm font-medium" onClick={() => setMobileMenuOpen(false)}>
                Features
              </Link>
              <Link href="#benefits" className="py-2 text-sm font-medium" onClick={() => setMobileMenuOpen(false)}>
                Benefits
              </Link>
              <Link href="#faq" className="py-2 text-sm font-medium" onClick={() => setMobileMenuOpen(false)}>
                FAQ
              </Link>
              <div className="flex flex-col gap-2 pt-2 border-t">
                <Link
                  href="/app"
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Open the App
                  <ChevronRight className="ml-1 size-4" />
                </Link>
              </div>
            </div>
          </motion.div>
        )}
      </header>
      <main className="flex-1">
        {/* Hero Section */}
        <section className="w-full py-20 md:py-32 lg:py-40 overflow-hidden">
          <div className="container px-4 md:px-6 relative">
            <div className="absolute inset-0 -z-10 h-full w-full bg-white dark:bg-black bg-[linear-gradient(to_right,#f0f0f0_1px,transparent_1px),linear-gradient(to_bottom,#f0f0f0_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,#1f1f1f_1px,transparent_1px),linear-gradient(to_bottom,#1f1f1f_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_0%,#000_70%,transparent_110%)]"></div>

            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
              className="text-center max-w-3xl mx-auto mb-12"
            >
              <Badge className="mb-4 rounded-full px-4 py-1.5 text-sm font-medium" variant="secondary">
                <Sparkles className="mr-1 size-3.5" /> Self-Hosted · AI-Powered · Yours
              </Badge>
              <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold tracking-tight mb-6">
                Your inbox, tamed by AI that{" "}
                <span className="bg-clip-text text-transparent bg-gradient-to-r from-primary via-fuchsia-500 to-primary">
                  never leaves your machine
                </span>
              </h1>
              <p className="text-lg md:text-xl text-muted-foreground mb-8 max-w-2xl mx-auto">
                MailMinder cleans, sorts, and summarizes your email with a local AI agent. Run models
                on your own hardware with the built-in llama.cpp server — free, private, no cloud
                account required.
              </p>
              <div className="flex flex-col sm:flex-row gap-4 justify-center">
                <Link
                  href="/app"
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-8 text-base font-medium text-primary-foreground transition-colors hover:bg-primary/90 h-12"
                >
                  Open the App
                  <ChevronRight className="ml-2 size-4" />
                </Link>
                <a
                  href="#how-it-works"
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full border border-input bg-background px-8 text-base font-medium transition-colors hover:bg-accent hover:text-accent-foreground h-12"
                >
                  How It Works
                </a>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-4 mt-6 text-sm text-muted-foreground">
                <div className="flex items-center gap-1">
                  <Check className="size-4 text-primary" />
                  <span>Free and open source (Apache-2.0)</span>
                </div>
                <div className="flex items-center gap-1">
                  <Check className="size-4 text-primary" />
                  <span>100% local AI</span>
                </div>
                <div className="flex items-center gap-1">
                  <Check className="size-4 text-primary" />
                  <span>No account, no license key</span>
                </div>
              </div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 40 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.7, delay: 0.2 }}
              className="relative mx-auto max-w-5xl"
            >
              <div className="rounded-xl overflow-hidden shadow-2xl border border-border/40 bg-background">
                <HeroPreview />
                <div className="absolute inset-0 rounded-xl ring-1 ring-inset ring-black/10 dark:ring-white/10 pointer-events-none"></div>
              </div>
              <div className="absolute -bottom-6 -right-6 -z-10 h-[300px] w-[300px] rounded-full bg-gradient-to-br from-primary/30 to-secondary/30 blur-3xl opacity-70"></div>
              <div className="absolute -top-6 -left-6 -z-10 h-[300px] w-[300px] rounded-full bg-gradient-to-br from-secondary/30 to-primary/30 blur-3xl opacity-70"></div>
            </motion.div>
          </div>
        </section>

        {/* Integrations Section */}
        <section className="w-full py-12 border-y bg-muted/30">
          <div className="container px-4 md:px-6">
            <div className="grid gap-8 md:grid-cols-2 text-center md:text-left">
              <div className="space-y-3">
                <p className="text-sm font-medium text-muted-foreground">Works with your mail</p>
                <div className="flex flex-wrap items-center justify-center md:justify-start gap-2">
                  {["Gmail", "Outlook", "Fastmail", "iCloud", "Proton Bridge", "Any IMAP server"].map((name) => (
                    <Badge key={name} variant="outline" className="rounded-full px-3 py-1 text-sm font-normal">
                      <Mail className="mr-1.5 size-3.5 text-primary" /> {name}
                    </Badge>
                  ))}
                </div>
              </div>
              <div className="space-y-3">
                <p className="text-sm font-medium text-muted-foreground">And the AI runtime you choose</p>
                <div className="flex flex-wrap items-center justify-center md:justify-start gap-2">
                  {["llama.cpp (built-in)", "Ollama", "LM Studio", "OpenAI", "Any OpenAI-compatible API"].map(
                    (name) => (
                      <Badge key={name} variant="outline" className="rounded-full px-3 py-1 text-sm font-normal">
                        <Cpu className="mr-1.5 size-3.5 text-primary" /> {name}
                      </Badge>
                    ),
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Features Section */}
        <section id="features" className="w-full py-20 md:py-32">
          <div className="container px-4 md:px-6">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5 }}
              className="flex flex-col items-center justify-center space-y-4 text-center mb-12"
            >
              <Badge className="rounded-full px-4 py-1.5 text-sm font-medium" variant="secondary">
                Features
              </Badge>
              <h2 className="text-3xl md:text-4xl font-bold tracking-tight">What It Does</h2>
              <p className="max-w-[800px] text-muted-foreground md:text-lg">
                MailMinder gives an AI agent the tools to sort, summarize, and clean up your inbox, while
                keeping your data on your machine.
              </p>
            </motion.div>

            <motion.div
              variants={container}
              initial="hidden"
              whileInView="show"
              viewport={{ once: true }}
              className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3"
            >
              {features.map((feature, i) => (
                <motion.div key={i} variants={item}>
                  <Card className="h-full overflow-hidden border-border/40 bg-gradient-to-b from-background to-muted/10 backdrop-blur transition-all hover:shadow-md">
                    <CardContent className="p-6 flex flex-col h-full">
                      <div className="size-10 rounded-full bg-primary/10 dark:bg-primary/20 flex items-center justify-center text-primary mb-4">
                        {feature.icon}
                      </div>
                      <h3 className="text-xl font-bold mb-2">{feature.title}</h3>
                      <p className="text-muted-foreground">{feature.description}</p>
                    </CardContent>
                  </Card>
                </motion.div>
              ))}
            </motion.div>
          </div>
        </section>

        {/* Benefits Section */}
        <section id="benefits" className="w-full py-20 md:py-32 bg-muted/30 relative overflow-hidden">
          <div className="absolute inset-0 -z-10 h-full w-full bg-white dark:bg-black bg-[linear-gradient(to_right,#f0f0f0_1px,transparent_1px),linear-gradient(to_bottom,#f0f0f0_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,#1f1f1f_1px,transparent_1px),linear-gradient(to_bottom,#1f1f1f_1px,transparent_1px)] bg-[size:4rem_4rem] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,#000_40%,transparent_100%)]"></div>

          <div className="container px-4 md:px-6 relative">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5 }}
              className="flex flex-col items-center justify-center space-y-4 text-center mb-16"
            >
              <Badge className="rounded-full px-4 py-1.5 text-sm font-medium" variant="secondary">
                Why Self-Hosted?
              </Badge>
              <h2 className="text-3xl md:text-4xl font-bold tracking-tight">
                The Benefits of Running MailMinder Locally
              </h2>
              <p className="max-w-[800px] text-muted-foreground md:text-lg">
                Your mail, your hardware, your model.
              </p>
            </motion.div>

            <div className="grid md:grid-cols-2 gap-x-12 gap-y-6 max-w-5xl mx-auto">
              {benefits.map((benefit, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 20 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.5, delay: i * 0.1 }}
                  className="flex gap-4"
                >
                  <div className="size-10 shrink-0 rounded-full bg-primary/10 dark:bg-primary/20 flex items-center justify-center text-primary">
                    {benefit.icon}
                  </div>
                  <div>
                    <h4 className="text-lg font-bold mb-1">{benefit.title}</h4>
                    <p className="text-muted-foreground">{benefit.description}</p>
                  </div>
                </motion.div>
              ))}
            </div>
          </div>
        </section>

        {/* How It Works Section */}
        <section className="w-full py-20 md:py-32">
          <div className="container px-4 md:px-6 relative">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5 }}
              className="flex flex-col items-center justify-center space-y-4 text-center mb-16"
            >
              <Badge className="rounded-full px-4 py-1.5 text-sm font-medium" variant="secondary">
                How It Works
              </Badge>
              <h2 className="text-3xl md:text-4xl font-bold tracking-tight">Simple Setup, Powerful Results</h2>
              <p className="max-w-[800px] text-muted-foreground md:text-lg">
                Clone it, install it, and point it at a mailbox.
              </p>
            </motion.div>

            <div className="grid md:grid-cols-3 gap-8 md:gap-12 relative">
              <div className="hidden md:block absolute top-1/2 left-0 right-0 h-0.5 bg-gradient-to-r from-transparent via-border to-transparent -translate-y-1/2 z-0"></div>

              {[
                {
                  step: "01",
                  title: "Download & Install",
                  description:
                    "Download the MailMinder installer and run it on your computer. The setup wizard will guide you through the process.",
                },
                {
                  step: "02",
                  title: "Connect Email & Pick Your AI",
                  description:
                    "Connect any IMAP mailbox, then download a local model from Hugging Face in one click — or point MailMinder at Ollama or a cloud API.",
                },
                {
                  step: "03",
                  title: "Enjoy Email Freedom",
                  description:
                    "Experience a cleaner inbox, prioritized messages, and time-saving summaries of your important emails.",
                },
              ].map((step, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 20 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.5, delay: i * 0.1 }}
                  className="relative z-10 flex flex-col items-center text-center space-y-4"
                >
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-primary to-primary/70 text-primary-foreground text-xl font-bold shadow-lg">
                    {step.step}
                  </div>
                  <h3 className="text-xl font-bold">{step.title}</h3>
                  <p className="text-muted-foreground">{step.description}</p>
                </motion.div>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ Section */}
        <section id="faq" className="w-full py-20 md:py-32">
          <div className="container px-4 md:px-6">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.5 }}
              className="flex flex-col items-center justify-center space-y-4 text-center mb-12"
            >
              <Badge className="rounded-full px-4 py-1.5 text-sm font-medium" variant="secondary">
                FAQ
              </Badge>
              <h2 className="text-3xl md:text-4xl font-bold tracking-tight">Frequently Asked Questions</h2>
              <p className="max-w-[800px] text-muted-foreground md:text-lg">
                Find answers to common questions about MailMinder.
              </p>
            </motion.div>

            <div className="mx-auto max-w-3xl">
              <Accordion type="single" collapsible className="w-full">
                {[
                  {
                    question: "Is MailMinder free?",
                    answer:
                      "Yes. MailMinder is open source under the Apache-2.0 license. There are no paid tiers, license keys, or accounts — clone the repository and run it.",
                  },
                  {
                    question: "Do I need an AI subscription or API key?",
                    answer:
                      "No. MailMinder ships with a built-in llama.cpp server that runs open models on your own hardware — pick a model in Settings and it downloads from Hugging Face. If you prefer, you can instead point MailMinder at Ollama, LM Studio, or any OpenAI-compatible cloud API with your own key.",
                  },
                  {
                    question: "How do I run it?",
                    answer:
                      "You need Node.js 22.19+ and pnpm. Run pnpm install, then start the API server and the web app — the README's Quick Start has the exact commands. A built-in demo mailbox lets you try everything before connecting a real account.",
                  },
                  {
                    question: "How does MailMinder protect my privacy?",
                    answer:
                      "Mail is synced into a local SQLite database on your machine, and the agent runs in-process. The only data that leaves your machine is the prompts sent to the model endpoint you choose — with the built-in llama.cpp runtime, that is your own hardware too.",
                  },
                  {
                    question: "Which email providers does MailMinder work with?",
                    answer:
                      "Any provider that supports IMAP, including Gmail, Outlook, Fastmail, iCloud, and Proton Mail through Proton Bridge. MailMinder currently connects one IMAP account per instance; POP3 is not supported.",
                  },
                  {
                    question: "How accurate is the AI at categorizing and summarizing email?",
                    answer:
                      "That depends on the model you run. MailMinder does not train its own model — categories and summaries come from the LLM you configure, so larger and newer models generally do better.",
                  },
                  {
                    question: "Where do I get help or report a bug?",
                    answer:
                      "MailMinder is a community open-source project. Open an issue on GitHub; see SECURITY.md for reporting vulnerabilities privately.",
                  },
                ].map((faq, i) => (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, y: 10 }}
                    whileInView={{ opacity: 1, y: 0 }}
                    viewport={{ once: true }}
                    transition={{ duration: 0.3, delay: i * 0.05 }}
                  >
                    <AccordionItem value={`item-${i}`} className="border-b border-border/40 py-2">
                      <AccordionTrigger className="text-left font-medium hover:no-underline">
                        {faq.question}
                      </AccordionTrigger>
                      <AccordionContent className="text-muted-foreground">{faq.answer}</AccordionContent>
                    </AccordionItem>
                  </motion.div>
                ))}
              </Accordion>
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="w-full py-20 md:py-32 bg-gradient-to-br from-primary to-primary/80 text-primary-foreground relative overflow-hidden">
          <div className="absolute inset-0 -z-10 bg-[linear-gradient(to_right,#ffffff10_1px,transparent_1px),linear-gradient(to_bottom,#ffffff10_1px,transparent_1px)] bg-[size:4rem_4rem]"></div>
          <div className="absolute -top-24 -left-24 w-64 h-64 bg-white/10 rounded-full blur-3xl"></div>
          <div className="absolute -bottom-24 -right-24 w-64 h-64 bg-white/10 rounded-full blur-3xl"></div>

          <div className="container px-4 md:px-6 relative">
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
              className="flex flex-col items-center justify-center space-y-6 text-center"
            >
              <h2 className="text-3xl md:text-4xl lg:text-5xl font-bold tracking-tight">
                Want to Try It?
              </h2>
              <p className="mx-auto max-w-[700px] text-primary-foreground/80 md:text-xl">
                MailMinder is free and open source under the Apache-2.0 license. Run it on your own
                machine, point it at your own model, and keep your mail where it belongs.
              </p>
              <Link
                href="/app"
                className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full bg-white px-10 text-base font-semibold text-primary transition-colors hover:bg-white/90 h-12"
              >
                Try the Demo Inbox
                <ChevronRight className="ml-1 size-4" />
              </Link>
            </motion.div>
          </div>
        </section>
      </main>
      <footer className="w-full border-t bg-background/95 backdrop-blur-sm">
        <div className="container flex flex-col gap-8 px-4 py-10 md:px-6 lg:py-16">
          <div className="grid gap-8 sm:grid-cols-2 md:grid-cols-4">
            <div className="space-y-4">
              <div className="flex items-center gap-2 font-bold">
                <div className="size-8 rounded-lg bg-gradient-to-br from-primary to-primary/70 flex items-center justify-center text-primary-foreground">
                  <Mail className="size-4" />
                </div>
                <span>MailMinder</span>
              </div>
              <p className="text-sm text-muted-foreground">
                The intelligent email assistant that runs on your machine. Clean, organize, categorize, and summarize
                your emails with complete privacy and no subscription fees.
              </p>
              <div className="flex gap-4">
                <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-5"
                  >
                    <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"></path>
                  </svg>
                  <span className="sr-only">Facebook</span>
                </Link>
                <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-5"
                  >
                    <path d="M22 4s-.7 2.1-2 3.4c1.6 10-9.4 17.3-18 11.6 2.2.1 4.4-.6 6-2C3 15.5.5 9.6 3 5c2.2 2.6 5.6 4.1 9 4-.9-4.2 4-6.6 7-3.8 1.1 0 3-1.2 3-1.2z"></path>
                  </svg>
                  <span className="sr-only">Twitter</span>
                </Link>
                <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="24"
                    height="24"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-5"
                  >
                    <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z"></path>
                    <rect width="4" height="12" x="2" y="9"></rect>
                    <circle cx="4" cy="4" r="2"></circle>
                  </svg>
                  <span className="sr-only">LinkedIn</span>
                </Link>
              </div>
            </div>
            <div className="space-y-4">
              <h4 className="text-sm font-bold">Product</h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <Link href="#features" className="text-muted-foreground hover:text-foreground transition-colors">
                    Features
                  </Link>
                </li>
                <li>
                  <Link href="#benefits" className="text-muted-foreground hover:text-foreground transition-colors">
                    Benefits
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Download
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-4">
              <h4 className="text-sm font-bold">Resources</h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Documentation
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Guides
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Blog
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Support
                  </Link>
                </li>
              </ul>
            </div>
            <div className="space-y-4">
              <h4 className="text-sm font-bold">Company</h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    About
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Contact
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link href="#" className="text-muted-foreground hover:text-foreground transition-colors">
                    Terms of Service
                  </Link>
                </li>
              </ul>
            </div>
          </div>
          <div className="flex flex-col gap-4 sm:flex-row justify-between items-center border-t border-border/40 pt-8">
            <p className="text-xs text-muted-foreground">
              MailMinder is open source under the Apache-2.0 license.
            </p>
            <div className="flex gap-4">
              <Link href="#" className="text-xs text-muted-foreground hover:text-foreground transition-colors">
                Privacy Policy
              </Link>
              <Link href="#" className="text-xs text-muted-foreground hover:text-foreground transition-colors">
                Terms of Service
              </Link>
              <Link href="#" className="text-xs text-muted-foreground hover:text-foreground transition-colors">
                Cookie Policy
              </Link>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}

