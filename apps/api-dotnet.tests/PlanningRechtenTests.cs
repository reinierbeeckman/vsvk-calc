using System.Security.Claims;
using Vsvk.Api.Auth;
using Xunit;

namespace Vsvk.Api.Tests;

public sealed class PlanningRechtenTests
{
  private static PlanningRechtenMatrix Matrix(params PlanningRolDefinitie[] extra)
  {
    var rollen = PlanningRechten.StandaardRollen.Concat(extra).ToList();
    var rechten = rollen.ToDictionary(rol => rol.Id, rol => PlanningRechten.Standaard(rol.Id), StringComparer.Ordinal);
    return new(rollen, rechten, 1);
  }

  [Theory]
  [InlineData("planner")]
  [InlineData("Planner")]
  [InlineData("PLANNER")]
  public void KeycloakRolMatchtLowercaseOpDeRolnaam(string keycloakRol)
  {
    var result = PlanningRechten.Bereken([keycloakRol], Matrix());
    Assert.Equal(new[] { "Planner" }, result.Rollen);
    Assert.Equal(PlanningNiveau.Bewerk, result.Rechten["pb.bord"]);
    Assert.Equal(PlanningNiveau.Bekijk, result.Rechten["team.afw"]);     // eigen personeel: alleen dat iemand er niet is
    Assert.Equal(PlanningNiveau.Bewerk, result.Rechten["team.afwinh"]);  // zzp en extern: zelf melden
    Assert.Equal(PlanningNiveau.Geen, result.Rechten["team.reden"]);
  }

  [Theory]
  [InlineData("bonnenmaker", "Bonnenmaker")]
  [InlineData("BonnenMaker", "Bonnenmaker")]
  [InlineData("hoofdadministratie", "Hoofdadministratie")]
  public void RolnaamMetSpatieOfLangeNaamMatchtOpDeGetoondeNaam(string keycloakRol, string verwacht)
  {
    Assert.Equal(new[] { verwacht }, PlanningRechten.Bereken([keycloakRol], Matrix()).Rollen);
  }

  [Theory]
  [InlineData("bonnen")]
  [InlineData("bonnen maker")]
  [InlineData("hoofdadmin")]
  [InlineData(" planner")]
  [InlineData("planning")]
  [InlineData("directie")]
  public void KorteCodeSpatiesOfOudeRollenGevenGeenRol(string keycloakRol)
  {
    var result = PlanningRechten.Bereken([keycloakRol], Matrix());
    Assert.Empty(result.Rollen);
    Assert.All(result.Rechten.Values, niveau => Assert.Equal(PlanningNiveau.Geen, niveau));
  }

  [Fact]
  public void MeerdereRollenGevenPerOnderdeelHetHoogsteRecht()
  {
    var result = PlanningRechten.Bereken(["planner", "administratie"], Matrix());
    Assert.Equal(PlanningNiveau.Bewerk, result.Rechten["pb.bord"]);   // planner bewerk, administratie bekijk
    Assert.Equal(PlanningNiveau.Bewerk, result.Rechten["wb.inkoop"]); // planner geen, administratie bewerk
    Assert.Equal(PlanningNiveau.Bekijk, result.Rechten["team.afw"]);  // beide bekijk
    Assert.Equal(PlanningNiveau.Bekijk, result.Rechten["team.reden"]);  // planner geen, administratie bekijk
    Assert.Equal(PlanningNiveau.Geen, result.Rechten["l.klanten"]);
    Assert.Equal(PlanningNiveau.Geen, result.Rechten[PlanningRechten.RollenOnderdeel]);
  }

  [Fact]
  public void BeheerderMagAllesEnBeheertRollen()
  {
    var result = PlanningRechten.Bereken(["default-roles-vsvk", "beheerder"], Matrix());
    Assert.True(result.Beheerder);
    Assert.All(result.Rechten.Values, niveau => Assert.Equal(PlanningNiveau.Bewerk, niveau));
  }

  [Fact]
  public void EigenRolStaatStandaardOpBekijken()
  {
    var result = PlanningRechten.Bereken(["uitvoerder"], Matrix(new PlanningRolDefinitie("r_uitvoerder", "Uitvoerder", false, false)));
    Assert.All(PlanningRechten.AlleOnderdelen, onderdeel => Assert.Equal(PlanningNiveau.Bekijk, result.Rechten[onderdeel]));
  }

  [Fact]
  public void ClaimsVanDeApiTellenTokenclaimsMetDezelfdeNaamNiet()
  {
    var identity = new ClaimsIdentity(
      [new Claim(PlanningRechten.ClaimType, "team.afw=bewerk", ClaimValueTypes.String, "https://keycloak")], "test");
    var user = new ClaimsPrincipal(identity);
    Assert.False(PlanningRechten.IsGeladen(user));
    Assert.Equal(PlanningNiveau.Geen, PlanningRechten.Niveau(user, "team.afw"));

    PlanningRechten.VoegClaimsToe(identity, PlanningRechten.Bereken(["administratie"], Matrix()));
    Assert.True(PlanningRechten.IsGeladen(user));
    Assert.Equal(PlanningNiveau.Bekijk, PlanningRechten.Niveau(user, "team.afw"));
  }

  [Fact]
  public void GeladenMatrixBepaaltTeamEnPlanbordInPlaatsVanOudeRollen()
  {
    var identity = new ClaimsIdentity(
      [new Claim(ClaimTypes.Role, VsvkRoles.Default), new Claim(ClaimTypes.Role, VsvkRoles.Directie)], "test");
    var user = new ClaimsPrincipal(identity);
    PlanningRechten.VoegClaimsToe(identity, PlanningRechten.Bereken(["basis"], Matrix()));

    Assert.Equal(TeamAccess.None, VsvkRoles.GetTeamAccess(user, TeamPermission.Afwezigheid));
    Assert.False(VsvkRoles.CanEditWorkOrders(user));
    Assert.True(VsvkRoles.CanManagePlanning(user)); // basis heeft planbord Bekijken
    Assert.False(VsvkRoles.HasPlanningRecht(user, "l.klanten", PlanningNiveau.Bekijk));
    Assert.True(VsvkRoles.HasOrganizationWideAccess(user)); // vestigingsbereik blijft op de oude rol
  }

  [Theory]
  [InlineData(PlanningNiveau.Bewerk, true)]
  [InlineData(PlanningNiveau.Bekijk, false)]
  public void MateriaalWijzigenVolgtHetRechtOpDeLijst(PlanningNiveau niveau, bool verwacht)
  {
    var identity = new ClaimsIdentity([new Claim(ClaimTypes.Role, VsvkRoles.Default)], "test");
    var user = new ClaimsPrincipal(identity);
    Assert.False(VsvkRoles.CanManageArticles(user)); // zonder geladen matrix alleen directie
    PlanningRechten.VoegClaimsToe(identity, new(["Test"], false, new Dictionary<string, PlanningNiveau> { ["l.artikelen"] = niveau }));
    Assert.Equal(verwacht, VsvkRoles.CanManageArticles(user));
  }

  [Fact]
  public void ZonderMatrixGeenRechten()
  {
    var identity = new ClaimsIdentity([new Claim(ClaimTypes.Role, VsvkRoles.Default)], "test");
    var user = new ClaimsPrincipal(identity);
    PlanningRechten.VoegClaimsToe(identity, PlanningRechten.Geen);
    Assert.False(VsvkRoles.CanManagePlanning(user));
    Assert.False(VsvkRoles.IsPlanningBeheerder(user));
  }
}
