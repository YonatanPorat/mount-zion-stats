"""Generate DEMO data in the same schema the collector writes (for local preview only)."""
import json, random, datetime, pathlib, sys
random.seed(7)
out = pathlib.Path(sys.argv[1])
(out/"days").mkdir(parents=True, exist_ok=True)
teams = ["EZis","The A Team","Sonix & Ref","Migos & B-hoes","REDEEM TEAM",
         "Daniel's Slam-Dunk Team","Yoni's Team","Made u look","Dafni's Underdog"]
nba = ["BOS","NYK","LAL","GSW","DEN","OKC","SAS","MIL","PHX","DAL","MIA","CLE","MIN","HOU","SAC"]
pos = ["PG","SG","SF","PF","C","PG,SG","SF,PF","PF,C"]
rosters = {}
for i,t in enumerate(teams, start=1):
    rosters[i] = [{"name": f"Demo Player {i}-{k+1}", "nba": random.choice(nba), "pos": random.choice(pos),
                   "base": random.uniform(14,45)} for k in range(13)]
start = datetime.date(2026,10,21); end = datetime.date(2026,12,15)
days=[]
d=start
def fp(s): return s["pts"]+s["reb"]+1.5*s["ast"]+2*s["stl"]+1.5*s["blk"]-2*s["to"]+.5*s["fgm"]-.5*s["fga"]+.5*s["ftm"]-.5*s["fta"]
while d<=end:
    day={"date":d.isoformat(),"updated":d.isoformat()+"T09:00:00+02:00","final":True,"teams":[]}
    for tid,ro in rosters.items():
        players=[]; slots=["G","G","F","F","C"]+["BN"]*7+["IL"]
        random.shuffle(ro[5:12])
        for k,p in enumerate(ro):
            played = random.random()<0.55 and slots[k]!="IL"
            st=None; f=None
            if played:
                pts=max(0,int(random.gauss(p["base"]*0.6,7))); fga=max(1,int(pts/2.2)); fgm=min(fga,int(fga*random.uniform(.35,.6)))
                fta=random.randint(0,8); ftm=min(fta,int(fta*random.uniform(.6,.95)))
                st={"pts":pts,"reb":random.randint(1,13),"ast":random.randint(0,10),"stl":random.randint(0,3),
                    "blk":random.randint(0,3),"to":random.randint(0,5),"fgm":fgm,"fga":fga,"ftm":ftm,"fta":fta,"tpm":random.randint(0,5),"min":random.randint(18,40)}
                f=round(fp(st)*2)/2
            players.append({"name":p["name"],"nba":p["nba"],"pos":p["pos"],"slot":slots[k],"fpts":f,"stats":st,"played":played})
        total=sum(p["fpts"] or 0 for p in players if p["slot"] not in ("BN","IL"))
        day["teams"].append({"id":tid,"name":teams[tid-1],"total":total,"players":players})
    (out/"days"/f"{d.isoformat()}.json").write_text(json.dumps(day))
    days.append(d.isoformat()); d+=datetime.timedelta(days=1)
index={"league":{"id":71750,"name":"Mount Zion","season":"2026-27","demo":True,
        "scoring":"PTS 1 · REB 1 · AST 1.5 · STL 2 · BLK 1.5 · TO -2 · FGM +0.5 · FGA -0.5 · FTM +0.5 · FTA -0.5"},
       "updated":"2026-12-16T08:00:00+02:00",
       "teams":[{"id":i,"name":t} for i,t in enumerate(teams,1)],
       "standings":[], "days":days}
(out/"index.json").write_text(json.dumps(index,ensure_ascii=False,indent=1))
print(len(days),"days")
