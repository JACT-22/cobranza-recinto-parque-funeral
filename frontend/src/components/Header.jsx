// src/components/Header.jsx
import React from "react";
import logoSmall from "../assets/logos/logo-recinto.png";

export default function Header() {
  return (
    <header style={styles.header}>
      <img src={logoSmall} alt="Recinto Parque Funeral" style={styles.logo} />
      <h1 style={styles.title}>Recinto Parque Funeral · Cobranza</h1>
      {/* Ejemplo: aquí podría ir un botón de logout */}
      <button style={styles.btn}>Salir</button>
    </header>
  );
}

const styles = {
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "10px 20px",
    borderBottom: "1px solid #ddd",
    background: "#fff",
    position: "sticky",
    top: 0,
    zIndex: 1000,
  },
  logo: {
    height: 30, // ajusta al tamaño chico
  },
  title: {
    fontSize: "1.1rem",
    fontWeight: "600",
    margin: 0,
  },
  btn: {
    padding: "6px 12px",
    borderRadius: 6,
    border: "1px solid #111",
    background: "#111",
    color: "#fff",
    cursor: "pointer",
  },
};
