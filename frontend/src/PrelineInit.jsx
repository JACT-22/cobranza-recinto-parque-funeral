// src/PrelineInit.jsx
import { useEffect } from "react";
import { useLocation } from "react-router-dom";

function PrelineInit() {
  const { pathname } = useLocation();

  useEffect(() => {
    // Re-inicializa Preline cuando cambias de página
    window.HSStaticMethods?.autoInit();
  }, [pathname]);

  return null; // No renderiza nada en pantalla
}

export default PrelineInit;
