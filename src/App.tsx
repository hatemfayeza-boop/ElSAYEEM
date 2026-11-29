import { ArrowLeft, ArrowUpLeft, BarChart3, BriefcaseBusiness, Calculator, Check, ShieldCheck } from 'lucide-react'

const services = [
  {
    icon: Calculator,
    number: '01',
    title: 'الاستشارات الضريبية',
    description: 'إرشاد واضح للالتزامات والإقرارات الضريبية، لتتخذ قراراتك بثقة وتلتزم بما يناسب نشاطك.',
  },
  {
    icon: BarChart3,
    number: '02',
    title: 'التخطيط والتحليل المالي',
    description: 'رؤية عملية للتدفقات النقدية والميزانيات تساعدك على فهم الأرقام والتخطيط للنمو.',
  },
  {
    icon: BriefcaseBusiness,
    number: '03',
    title: 'المحاسبة وإدارة الأعمال',
    description: 'تنظيم مالي ومحاسبي يناسب الشركات الناشئة والصغيرة والمتوسطة ورواد الأعمال.',
  },
]

function Brand() {
  return (
    <a className="brand" href="#home" aria-label="الصايم للاستشارات المالية والضريبية، الرئيسية">
      <span className="brand-mark" aria-hidden="true">ص</span>
      <span className="brand-copy">
        <strong>الصايم</strong>
        <span>للاستشارات المالية والضريبية</span>
      </span>
    </a>
  )
}

function Header() {
  return (
    <header className="site-header">
      <div className="header-inner">
        <Brand />
        <nav className="main-nav" aria-label="التنقل الرئيسي">
          <a href="#services">خدماتنا</a>
          <a href="#about">من نحن</a>
          <a href="#contact">تواصل معنا</a>
        </nav>
        <a className="header-cta" href="#contact">اطلب استشارة <ArrowLeft size={16} aria-hidden="true" /></a>
      </div>
    </header>
  )
}

function Hero() {
  return (
    <section className="hero" id="home">
      <div className="hero-grid" aria-hidden="true" />
      <div className="hero-content">
        <div className="eyebrow"><span /> شريكك في وضوح الأرقام</div>
        <h1>قرارات مالية<br /><span>أكثر ثقة.</span></h1>
        <p className="hero-description">
          استشارات مالية وضريبية متخصصة تساعد الشركات ورواد الأعمال على فهم أرقامهم، وتنظيم أعمالهم، والنمو بخطوات أوضح.
        </p>
        <div className="hero-actions">
          <a className="button button-primary" href="#contact">ابدأ المحادثة <ArrowLeft size={17} aria-hidden="true" /></a>
          <a className="text-link" href="#services">اكتشف خدماتنا <ArrowUpLeft size={16} aria-hidden="true" /></a>
        </div>
        <div className="hero-proof"><ShieldCheck size={17} aria-hidden="true" /><span>وضوح مهني. نصيحة عملية. علاقة طويلة الأمد.</span></div>
      </div>
      <div className="hero-art" aria-hidden="true">
        <div className="orbit orbit-outer" />
        <div className="orbit orbit-inner" />
        <div className="art-core"><span className="art-symbol">ص</span><span className="art-caption">وضوح<br />مالي</span></div>
        <div className="floating-card card-top"><span className="card-dot" /><span>رؤية أوضح</span><ArrowUpLeft size={15} /></div>
        <div className="floating-card card-bottom"><span className="mini-bars"><i /><i /><i /><i /></span><span>نمو بخطوات مدروسة</span></div>
      </div>
      <div className="hero-bottom-note"><span>01</span><span className="note-rule" /><span>استشارات للأعمال التي تطمح للأفضل</span></div>
    </section>
  )
}

function Services() {
  return (
    <section className="section services-section" id="services">
      <div className="section-heading">
        <div>
          <div className="section-kicker">كيف نساعدك</div>
          <h2>الأساس المالي<br /><span>لنمو أعمالك.</span></h2>
        </div>
        <p>حلول عملية مصممة لتبسيط التفاصيل المالية، حتى تتمكن من التركيز على ما تفعله بأفضل صورة.</p>
      </div>
      <div className="service-grid">
        {services.map(({ icon: Icon, number, title, description }) => (
          <article className="service-card" key={number}>
            <div className="service-top"><span className="service-icon"><Icon size={21} strokeWidth={1.7} aria-hidden="true" /></span><span className="service-number">{number}</span></div>
            <h3>{title}</h3>
            <p>{description}</p>
            <a href="#contact" aria-label={`استفسر عن ${title}`} className="service-link">اكتشف المزيد <ArrowLeft size={15} aria-hidden="true" /></a>
          </article>
        ))}
      </div>
    </section>
  )
}

function About() {
  return (
    <section className="about-section" id="about">
      <div className="about-inner">
        <div className="about-label"><span>لماذا الصايم؟</span><span className="about-line" /></div>
        <div className="about-copy">
          <h2>الأرقام ليست مجرد تقارير.<br /><span>إنها بداية قرار أفضل.</span></h2>
          <p>نترجم التعقيد المالي والضريبي إلى خطوات مفهومة تناسب واقع شركتك وطموحك. نعمل مع رواد الأعمال والشركات في مصر والمنطقة العربية، بعناية مهنية وتواصل مباشر.</p>
          <ul>
            <li><Check size={16} aria-hidden="true" /> توصيات واضحة قابلة للتطبيق</li>
            <li><Check size={16} aria-hidden="true" /> حلول تناسب مرحلة ونشاط عملك</li>
            <li><Check size={16} aria-hidden="true" /> تواصل مهني باللغة التي تفضلها</li>
          </ul>
        </div>
        <div className="about-stat"><strong>360°</strong><span>نظرة متكاملة<br />على أعمالك</span><div className="stat-ring" aria-hidden="true" /></div>
      </div>
    </section>
  )
}

function Contact() {
  return (
    <section className="contact-section" id="contact">
      <div className="contact-card">
        <div className="contact-copy">
          <div className="section-kicker">الخطوة الأولى تبدأ هنا</div>
          <h2>لديك سؤال عن<br /><span>أعمالك؟</span></h2>
          <p>أخبرنا باحتياجك، وسنساعدك على الوصول إلى الخطوة التالية بوضوح.</p>
        </div>
        <a className="button button-light" href="https://wa.me/201203203463" target="_blank" rel="noreferrer">تواصل عبر واتساب <ArrowLeft size={17} aria-hidden="true" /></a>
        <div className="contact-decoration" aria-hidden="true">ص</div>
      </div>
    </section>
  )
}

function Footer() {
  return (
    <footer className="site-footer">
      <Brand />
      <p>الصايم للاستشارات المالية والضريبية</p>
      <span>© {new Date().getFullYear()} جميع الحقوق محفوظة</span>
    </footer>
  )
}

export default function App() {
  return (
    <>
      <Header />
      <main>
        <Hero />
        <Services />
        <About />
        <Contact />
      </main>
      <Footer />
    </>
  )
}
