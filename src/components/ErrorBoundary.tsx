import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{children: React.ReactNode}, State> {
  state: State = {hasError: false, message: ''};

  static getDerivedStateFromError(error: Error): State {
    let message = 'حدث خطأ غير متوقع في عرض هذه الصفحة.';
    try {
      const parsed = JSON.parse(error.message) as {error?: string};
      if (parsed.error?.includes('Missing or insufficient permissions')) {
        message = 'ليست لديك صلاحية للوصول إلى هذه البيانات حاليًا.';
      }
    } catch {
      if (error.message && error.message.length < 180) {
        message = error.message;
      }
    }
    return {hasError: true, message};
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[60vh] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">تعذر تحميل المحتوى</h2>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{this.state.message}</p>
            <button
              onClick={() => {
                this.setState({hasError: false, message: ''});
                window.location.href = '/';
              }}
              className="mt-6 rounded-lg bg-[#0B57D0] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0842A0] transition-colors cursor-pointer"
            >
              العودة للرئيسية
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
