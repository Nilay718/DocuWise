import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import AppRoutes from './routes/AppRoutes';

const ThemedToaster = () => {
  const { isDark } = useTheme();

  return (
    <Toaster
      position="bottom-right"
      toastOptions={{
        duration: 4000,
        style: isDark
          ? {
              background: '#1C2533',
              color: '#E8EDF4',
              border: '1px solid rgba(230, 235, 242, 0.14)',
              borderRadius: '8px',
              fontSize: '13px',
              fontFamily: "'Instrument Sans', system-ui, sans-serif",
              boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
            }
          : {
              background: '#1F1B16',
              color: '#FDFBF7',
              border: '1px solid rgba(253, 251, 247, 0.12)',
              borderRadius: '8px',
              fontSize: '13px',
              fontFamily: "'Instrument Sans', system-ui, sans-serif",
              boxShadow: '0 8px 24px rgba(31, 27, 22, 0.14)',
            },
      }}
    />
  );
};

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppRoutes />
        <ThemedToaster />
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
